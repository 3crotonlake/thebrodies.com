// Photos and videos live in Cloudflare R2 (the "thebrodies-images" bucket), the same place the old
// thebrodies.com kept them, so every old photo keeps working. A photo's `publicId` is its R2 key,
// e.g. "images/2026_oxford_grad/IMG_1234.jpg", and it is served at https://thebrodies.com/<key>.
//
// Uploads go through this Worker: small files in one request, big videos in 50 MB chunks
// (R2 multipart). Videos from Google Photos are copied here by the Worker, because Google's
// video server doesn't let a browser download them.
import { HttpError, json, readJson, str } from './util.js';

export const photosReady = (env) => !!env.IMAGES;

// A valid key: under images/, plain characters only, no "..".
export function validKey(k) {
  return typeof k === 'string' && k.length <= 300 && /^images\/[\w.\-\/]+$/.test(k) && !k.includes('..') && !k.endsWith('/');
}

// Folder names and file names are cleaned to letters, digits, dot, dash and underscore.
const clean = (v, max = 120) => str(v, max).replace(/[^\w.\-]+/g, '_').replace(/^[._]+/, '').slice(0, max);
const cleanFolder = (v) => str(v, 120).split('/').map((s) => clean(s, 60)).filter(Boolean).join('/') || 'misc';

// A new key for an upload: images/<folder>/<name>, with a short random tag so two photos called IMG_0001.jpg don't collide.
export function newKey(folder, name) {
  const base = clean(name) || 'photo';
  const dot = base.lastIndexOf('.');
  const tag = crypto.randomUUID().slice(0, 6);
  const file = dot > 0 ? `${base.slice(0, dot)}_${tag}${base.slice(dot)}` : `${base}_${tag}`;
  return `images/${cleanFolder(folder)}/${file}`;
}

// While the new site is being tried out next to the old one, both share the same bucket. Deleting a photo
// on the new site must not delete the file the old site still shows, so removing files is OFF unless
// the DELETE_FILES setting is "1" (turn it on once the new site has replaced the old one).
export async function destroyPhoto(env, key) {
  if (env.DELETE_FILES !== '1' || !validKey(key) || !env.IMAGES) return;
  try { await env.IMAGES.delete(key); } catch (err) { console.error('Could not delete', key, err && err.message); }
}

// ---------- serving /images/... (with byte ranges, which iPhones need to play video) ----------
export async function serveImage(request, env) {
  const key = decodeURIComponent(new URL(request.url).pathname.slice(1));
  if (!env.IMAGES) return new Response('Not found', { status: 404 });
  const range = request.headers.get('Range');
  let object = null;
  if (range) { try { object = await env.IMAGES.get(key, { range: request.headers }); } catch { object = null; } }
  if (!object) object = await env.IMAGES.get(key);
  if (!object) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('Cache-Control', 'public, max-age=31536000');
  headers.set('Accept-Ranges', 'bytes');
  if (object.httpEtag) headers.set('ETag', object.httpEtag);
  const body = request.method === 'HEAD' ? null : object.body;
  if (range && object.range) {
    const r = object.range;
    let start, end;
    if (r.suffix !== undefined) { start = Math.max(0, object.size - r.suffix); end = object.size - 1; }
    else { start = r.offset || 0; end = r.length !== undefined ? Math.min(start + r.length, object.size) - 1 : object.size - 1; }
    headers.set('Content-Range', `bytes ${start}-${end}/${object.size}`);
    return new Response(body, { status: 206, headers });
  }
  return new Response(body, { headers });
}

// ---------- uploads (admin only; index.js checks that before calling these) ----------
const fixVideoType = (t) => (t === 'video/quicktime' ? 'video/mp4' : t); // lets Chrome play iPhone .mov files

// POST /api/upload?folder=...&name=...   body = the file
export async function uploadSmall(request, env, url) {
  if (!photosReady(env)) throw new HttpError(500, 'Photo storage (R2) isn’t connected. Add the IMAGES binding (see SETUP.md).');
  const key = newKey(url.searchParams.get('folder'), url.searchParams.get('name'));
  const type = fixVideoType((request.headers.get('Content-Type') || 'image/jpeg').split(';')[0]);
  await env.IMAGES.put(key, request.body, { httpMetadata: { contentType: type } });
  return json({ publicId: key });
}

// Big videos in chunks: create -> part (many) -> complete, or abort.
//   POST /api/upload-mp/create?folder=&name=   (X-File-Type header)  -> { key, uploadId }
//   PUT  /api/upload-mp/part?key=&uploadId=&part=N   body = chunk     -> { partNumber, etag }
//   POST /api/upload-mp/complete?key=&uploadId=   { parts }           -> { publicId }
//   POST /api/upload-mp/abort?key=&uploadId=
export async function uploadMultipart(request, env, url, action) {
  if (!photosReady(env)) throw new HttpError(500, 'Photo storage (R2) isn’t connected.');
  if (action === 'create' && request.method === 'POST') {
    const key = newKey(url.searchParams.get('folder'), url.searchParams.get('name'));
    const type = fixVideoType(request.headers.get('X-File-Type') || 'video/mp4');
    const mp = await env.IMAGES.createMultipartUpload(key, { httpMetadata: { contentType: type } });
    return json({ key: mp.key, uploadId: mp.uploadId });
  }
  const key = url.searchParams.get('key'), uploadId = url.searchParams.get('uploadId');
  if (!validKey(key) || !uploadId) throw new HttpError(400, 'Bad upload.');
  const mp = env.IMAGES.resumeMultipartUpload(key, uploadId);
  if (action === 'part' && request.method === 'PUT') {
    const n = parseInt(url.searchParams.get('part'), 10);
    if (!(n >= 1 && n <= 10000)) throw new HttpError(400, 'Bad chunk number.');
    return json(await mp.uploadPart(n, request.body));
  }
  if (action === 'complete' && request.method === 'POST') {
    const { parts } = await readJson(request);
    await mp.complete(Array.isArray(parts) ? parts : []);
    return json({ publicId: key });
  }
  if (action === 'abort' && request.method === 'POST') {
    await mp.abort();
    return json({ ok: true });
  }
  throw new HttpError(400, 'Bad upload request.');
}

// POST /api/gp-fetch   { url, token, folder, name } -> { publicId }
// Copies a Google Photos video (or photo) into R2. Only googleusercontent.com addresses are fetched.
export async function googlePhotosFetch(request, env) {
  if (!photosReady(env)) throw new HttpError(500, 'Photo storage (R2) isn’t connected.');
  const { url: src, token, folder, name } = await readJson(request);
  const okHost = (h) => h === 'googleusercontent.com' || h.endsWith('.googleusercontent.com');
  let u;
  try { u = new URL(src); } catch { throw new HttpError(400, 'Bad source.'); }
  if (u.protocol !== 'https:' || !okHost(u.hostname)) throw new HttpError(400, 'Bad source.');
  const auth = { Authorization: 'Bearer ' + str(token, 4000) };
  let res = await fetch(u.toString(), { headers: auth, redirect: 'manual' });
  for (let hops = 0; res.status >= 300 && res.status < 400 && hops < 5; hops++) {
    u = new URL(res.headers.get('Location'), u);
    if (u.protocol !== 'https:' || !okHost(u.hostname)) throw new HttpError(400, 'Bad redirect.');
    res = await fetch(u.toString(), { headers: auth, redirect: 'manual' });
  }
  if (!res.ok) throw new HttpError(502, `Google download failed (${res.status}). If the video is new, Google may still be processing it; try again in a few minutes.`);
  let ct = (res.headers.get('Content-Type') || 'video/mp4').split(';')[0];
  if (ct === 'video/quicktime' || (!/^video\//.test(ct) && !/^image\//.test(ct))) ct = 'video/mp4';
  const key = newKey(folder, name);
  const len = parseInt(res.headers.get('Content-Length') || '', 10);
  let body = res.body;
  if (len > 0) { const fl = new FixedLengthStream(len); res.body.pipeTo(fl.writable); body = fl.readable; }
  else body = await res.arrayBuffer();
  await env.IMAGES.put(key, body, { httpMetadata: { contentType: ct } });
  return json({ publicId: key });
}

// ---------- picture size from the first bytes of a file (JPEG / PNG / WebP / GIF) ----------
// Used when importing old photos, which were stored without their width and height.
export async function imageSize(env, key) {
  try {
    const obj = await env.IMAGES.get(key, { range: { offset: 0, length: 262144 } });
    if (!obj) return null;
    return sizeFromBytes(new Uint8Array(await obj.arrayBuffer()));
  } catch { return null; }
}

export function sizeFromBytes(b) {
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  const le16 = (i) => b[i] | (b[i + 1] << 8);
  const le32 = (i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  if (b[0] === 0x89 && b[1] === 0x50) return { width: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, height: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 }; // PNG
  if (b[0] === 0x47 && b[1] === 0x49) return { width: le16(6), height: le16(8) }; // GIF
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) { // WebP
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === 'VP8 ') return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (kind === 'VP8L') { const v = le32(21); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8X') return { width: 1 + (b[24] | b[25] << 8 | b[26] << 16), height: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
  }
  if (b[0] === 0xff && b[1] === 0xd8) { // JPEG: walk the segments to the frame header; honour the EXIF orientation
    let i = 2, orient = 1;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = u16(i + 2);
      if (m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) orient = exifOrientation(b, i + 10) || orient; // "Exif"
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const h = u16(i + 5), w = u16(i + 7);
        return orient >= 5 ? { width: h, height: w } : { width: w, height: h };
      }
      i += 2 + len;
    }
  }
  return null;
}

function exifOrientation(b, t) { // t = start of the TIFF header
  const little = b[t] === 0x49;
  const r16 = (i) => (little ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]);
  const r32 = (i) => (little ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0 : ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
  const ifd = t + r32(t + 4);
  const n = r16(ifd);
  for (let k = 0; k < n && ifd + 2 + k * 12 + 10 < b.length; k++) {
    const e = ifd + 2 + k * 12;
    if (r16(e) === 0x0112) return r16(e + 8);
  }
  return 0;
}
