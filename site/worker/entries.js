// The extra sections of the site (besides Our Travels): the sections themselves ("areas") and the entries in them.
// An entry is one page: a year in "Year Wrapped", a project in "Travis' Projects", and so on.
import { HttpError, json, str, uuid, cropVal, rotVal } from './util.js';
import { loadSite, saveMeta, loadEntries, loadEntry, saveEntry, deleteEntry, setEntryOrder } from './db.js';
import { PHOTO_PREFIX, destroyPhoto } from './cloudinary.js';
import { cleanLayout, dropFromLayout } from './layout.js';

const AREA_TYPES = ['travel', 'pages', 'long', 'gallery']; // gallery = the section's page is itself one set of photos
const slug = (t) => str(t, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';
const yearVal = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1900 && n <= 2100 ? n : null; };
const notFound = () => new HttpError(404, 'Not found.');

// a photo gallery's one (hidden) page only counts once it has photos or notes
const hasContent = (entries, area) => entries.some((e) => e.area === area.id && (area.type !== 'gallery' || e.photos.length || e.notes));

// ---------- the sections of the site ----------
// body.areas = the whole list, in order. The travel section can't be removed. Removing any other section deletes its entries.
export async function putAreas(env, ctx, body, canDeletePhotos) {
  const list = Array.isArray(body.areas) ? body.areas.slice(0, 12) : null;
  if (!list || !list.length) throw new HttpError(400, 'Invalid list of sections.');
  const site = await loadSite(env);
  const entries = await loadEntries(env);
  const known = new Map(site.areas.map((a) => [a.id, a]));
  const taken = new Set();
  const next = [];
  for (const a of list) {
    const title = str(a && a.title, 40);
    if (!title) throw new HttpError(400, 'Every section needs a name.');
    const old = a && known.get(a.id);
    const want = AREA_TYPES.includes(a && a.type) && a.type !== 'travel' ? a.type : null;
    const type = old ? (old.type === 'travel' || !want ? old.type : want) : want || 'pages'; // a section can change style (not the travel one)
    if (old && type !== old.type && type === 'gallery' && entries.filter((e) => e.area === old.id).length > 1) throw new HttpError(400, `“${old.title}” has several pages, so it can’t become a photo gallery. Delete the extra ones first.`);
    let id = old ? old.id : slug(title);
    while (taken.has(id) || (!old && known.has(id))) id = slug(title) + '-' + uuid().slice(0, 4);
    taken.add(id);
    next.push({ id, title, type, itemLabel: str(a && a.itemLabel, 30) || (type === 'gallery' ? 'Photo' : type === 'long' ? 'Entry' : 'Page'), ...(old && old.cover ? { cover: old.cover } : {}) }); // the card's chosen photo stays
  }
  if (!next.some((a) => a.type === 'travel')) throw new HttpError(400, 'The travel section can’t be removed.');
  const gone = site.areas.filter((a) => !taken.has(a.id));
  if (gone.some((a) => a.type === 'travel')) throw new HttpError(400, 'The travel section can’t be removed.');
  if (gone.length) { // a section can only be removed once it is empty
    const full = gone.find((a) => hasContent(entries, a));
    if (full) throw new HttpError(400, `“${full.title}” still has pages or photos in it. Delete those first, then remove the section.`);
  }
  site.areas = next;
  await saveMeta(env, 'site', site);
  for (const e of entries) if (gone.some((a) => a.id === e.area)) await removeEntryNow(env, ctx, e, canDeletePhotos); // only an empty gallery page can be left
  return json(next);
}

// The photo on a section's card on the front page: one already on the site ({ photoId }) or a new upload ({ publicId, width, height }),
// with how it is cropped and zoomed. { clear: true } goes back to the automatic photo.
export async function putAreaCover(env, id, body) {
  const site = await loadSite(env);
  const area = site.areas.find((a) => a.id === id);
  if (!area) throw notFound();
  if (body.clear) delete area.cover;
  else {
    const crop = cropVal(body.crop);
    const dim = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
    if (body.photoId !== undefined) {
      const photoId = str(body.photoId, 64);
      if (!/^[\w-]{4,64}$/.test(photoId)) throw new HttpError(400, 'That photo isn’t valid.');
      area.cover = { photoId, crop };
    } else {
      const publicId = str(body.publicId, 200);
      if (!publicId.startsWith(PHOTO_PREFIX) || !/^[\w-]+$/.test(publicId)) throw new HttpError(400, 'That photo id isn’t valid.');
      area.cover = { publicId, width: dim(body.width), height: dim(body.height), ...(body.video === true ? { video: true } : {}), crop };
    }
  }
  await saveMeta(env, 'site', site);
  return json(area);
}

async function removeEntryNow(env, ctx, entry, canDeletePhotos) {
  await deleteEntry(env, entry.id);
  if (canDeletePhotos && ctx && ctx.waitUntil) ctx.waitUntil((async () => { for (const p of entry.photos) await destroyPhoto(env, p.publicId, !!p.video); })());
}

// ---------- entries ----------
export async function createEntry(env, body) {
  const site = await loadSite(env);
  const area = site.areas.find((a) => a.id === body.area && a.type !== 'travel');
  if (!area) throw new HttpError(400, 'Pick one of the sections.');
  const title = str(body.title, 160);
  if (!title) throw new HttpError(400, 'Give it a title.');
  const entry = {
    id: uuid(), area: area.id, title, summary: str(body.summary, 600), year: yearVal(body.year),
    notes: '', coverPhotoId: null, photos: [], layout: null,
  };
  await saveEntry(env, entry);
  return json(entry);
}

export async function updateEntry(env, id, b) {
  const entry = await loadEntry(env, id);
  if (!entry) throw notFound();
  if (b.title !== undefined) entry.title = str(b.title, 160) || entry.title;
  if (b.summary !== undefined) entry.summary = str(b.summary, 600);
  if (b.year !== undefined) entry.year = yearVal(b.year);
  if (b.coverPhotoId !== undefined) {
    const next = entry.photos.some((p) => p.id === b.coverPhotoId) ? b.coverPhotoId : null;
    if (next !== (entry.coverPhotoId || null)) entry.cropTile = null; // a new cover photo starts centered
    entry.coverPhotoId = next;
  }
  if (b.cropTile !== undefined) entry.cropTile = cropVal(b.cropTile);
  await saveEntry(env, entry);
  return json(entry);
}

export async function removeEntry(env, ctx, id, canDeletePhotos) {
  const entry = await loadEntry(env, id);
  if (!entry) throw notFound();
  await removeEntryNow(env, ctx, entry, canDeletePhotos);
  return json({ ok: true });
}

export async function entryExtra(env, id, what, body) {
  const entry = await loadEntry(env, id);
  if (!entry) throw notFound();
  if (what === 'notes') {
    entry.notes = str(body.notes, 50000);
    await saveEntry(env, entry);
    return json({ notes: entry.notes });
  }
  entry.layout = cleanLayout(new Set(entry.photos.map((p) => p.id)), body.sections);
  await saveEntry(env, entry);
  return json(entry.layout);
}

// put the entries of one section in a new order (for the long page: move a project up or down)
export async function reorderEntries(env, areaId, body) {
  const all = (await loadEntries(env)).filter((e) => e.area === areaId);
  const want = (Array.isArray(body.ids) ? body.ids : []).filter((id) => all.some((e) => e.id === id));
  const rest = all.map((e) => e.id).filter((id) => !want.includes(id));
  await setEntryOrder(env, [...want, ...rest]);
  return json({ ok: true });
}

// ---------- an entry's photos (already uploaded to Cloudinary by the browser; we record them) ----------
export async function addEntryPhoto(env, id, body) {
  const entry = await loadEntry(env, id);
  if (!entry) throw notFound();
  const publicId = str(body.publicId, 200);
  if (!publicId.startsWith(PHOTO_PREFIX) || !/^[\w-]+$/.test(publicId)) throw new HttpError(400, 'That photo id isn’t valid.');
  const have = entry.photos.find((p) => p.publicId === publicId);
  if (have) return json(have);
  const dim = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  const photo = { id: uuid(), publicId, width: dim(body.width), height: dim(body.height), caption: '', ...(body.video === true ? { video: true } : {}) }; // a video is stored like a photo, flagged
  entry.photos.push(photo);
  if (!entry.coverPhotoId) entry.coverPhotoId = photo.id;
  await saveEntry(env, entry);
  return json(photo);
}

export async function updateEntryPhoto(env, id, phid, body) {
  const entry = await loadEntry(env, id);
  const photo = entry && entry.photos.find((p) => p.id === phid);
  if (!photo) throw new HttpError(404, 'Photo not found.');
  if (body.caption !== undefined) photo.caption = str(body.caption, 500);
  if (body.rotate !== undefined) photo.rotate = rotVal(body.rotate);
  await saveEntry(env, entry);
  return json(photo);
}

export async function removeEntryPhoto(env, ctx, id, phid, canDeletePhotos) {
  const entry = await loadEntry(env, id);
  const photo = entry && entry.photos.find((p) => p.id === phid);
  if (!photo) throw new HttpError(404, 'Photo not found.');
  entry.photos = entry.photos.filter((p) => p !== photo);
  if (entry.coverPhotoId === photo.id) { entry.coverPhotoId = (entry.photos[0] && entry.photos[0].id) || null; entry.cropTile = null; }
  dropFromLayout(entry.layout, photo.id);
  await saveEntry(env, entry);
  if (canDeletePhotos && ctx && ctx.waitUntil) ctx.waitUntil(destroyPhoto(env, photo.publicId, !!photo.video));
  return json({ ok: true });
}
