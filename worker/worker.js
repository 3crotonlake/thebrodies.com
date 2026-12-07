function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
  });
}

function htmlResponse(html, status = 200, noCache = false) {
  const headers = { 'Content-Type': 'text/html;charset=utf-8' };
  if (noCache) headers['Cache-Control'] = 'no-store';
  return new Response(html, { status, headers });
}

function authenticate() { return true; }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Password'
        }
      });
    }

    // ── IMAGES from R2 ──────────────────────────────────────────
    if (path.startsWith('/images/')) {
      const key = path.slice(1);
      // Supports byte-range requests, which iPhones need to play video
      const rangeHdr = request.headers.get('Range');
      let object = null;
      if (rangeHdr) { try { object = await env.IMAGES.get(key, { range: request.headers }); } catch (e) { object = null; } }
      if (!object) object = await env.IMAGES.get(key);
      if (!object) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      object.writeHttpMetadata(headers);
      headers.set('Cache-Control', 'public, max-age=31536000');
      headers.set('Accept-Ranges', 'bytes');
      if (object.httpEtag) headers.set('ETag', object.httpEtag);
      const body = request.method === 'HEAD' ? null : object.body;
      if (rangeHdr && object.range) {
        const r = object.range;
        let start, end;
        if (r.suffix !== undefined) { start = Math.max(0, object.size - r.suffix); end = object.size - 1; }
        else { start = r.offset || 0; end = r.length !== undefined ? Math.min(start + r.length, object.size) - 1 : object.size - 1; }
        headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + object.size);
        return new Response(body, { status: 206, headers });
      }
      return new Response(body, { headers });
    }

    // ── API ROUTES ───────────────────────────────────────────────

    if (path === '/api/trips' && request.method === 'GET') {
      const index = await env.CONTENT.get('trips:index', { type: 'json' });
      return jsonResponse(index || []);
    }

    if (path.startsWith('/api/trip/') && request.method === 'GET') {
      const slug = path.slice(10);
      const trip = await env.CONTENT.get('trip:' + slug, { type: 'json' });
      if (!trip) return jsonResponse({ error: 'Not found' }, 404);
      return jsonResponse(trip);
    }

    if (path.startsWith('/api/trip/') && request.method === 'PUT') {
      if (!authenticate(request)) return jsonResponse({ error: 'Unauthorized' }, 401);
      const slug = path.slice(10);
      const body = await request.json();
      await env.CONTENT.put('trip:' + slug, JSON.stringify(body));
      let index = await env.CONTENT.get('trips:index', { type: 'json' }) || [];
      if (!index.includes(slug)) {
        index.unshift(slug);
        await env.CONTENT.put('trips:index', JSON.stringify(index));
      }
      return jsonResponse({ ok: true });
    }

    if (path.startsWith('/api/trip/') && request.method === 'DELETE') {
      if (!authenticate(request)) return jsonResponse({ error: 'Unauthorized' }, 401);
      const slug = path.slice(10);
      await env.CONTENT.delete('trip:' + slug);
      let index = await env.CONTENT.get('trips:index', { type: 'json' }) || [];
      index = index.filter(s => s !== slug);
      await env.CONTENT.put('trips:index', JSON.stringify(index));
      return jsonResponse({ ok: true });
    }

    // GET /api/cocktails — list cocktail slugs
    if (path === '/api/cocktails' && request.method === 'GET') {
      const index = await env.CONTENT.get('cocktails:index', { type: 'json' });
      return jsonResponse(index || []);
    }

    // GET /api/cocktail/:slug
    if (path.startsWith('/api/cocktail/') && request.method === 'GET') {
      const slug = path.slice(14);
      const c = await env.CONTENT.get('cocktail:' + slug, { type: 'json' });
      if (!c) return jsonResponse({ error: 'Not found' }, 404);
      return jsonResponse(c);
    }

    // PUT /api/cocktail/:slug
    if (path.startsWith('/api/cocktail/') && request.method === 'PUT') {
      const slug = path.slice(14);
      const body = await request.json();
      await env.CONTENT.put('cocktail:' + slug, JSON.stringify(body));
      let index = await env.CONTENT.get('cocktails:index', { type: 'json' }) || [];
      if (!index.includes(slug)) { index.push(slug); await env.CONTENT.put('cocktails:index', JSON.stringify(index)); }
      return jsonResponse({ ok: true });
    }

    // DELETE /api/cocktail/:slug
    if (path.startsWith('/api/cocktail/') && request.method === 'DELETE') {
      const slug = path.slice(14);
      await env.CONTENT.delete('cocktail:' + slug);
      let index = await env.CONTENT.get('cocktails:index', { type: 'json' }) || [];
      index = index.filter(s => s !== slug);
      await env.CONTENT.put('cocktails:index', JSON.stringify(index));
      return jsonResponse({ ok: true });
    }

    // Google Photos videos: the browser can't download them (Google's video
    // server sends no CORS headers), so the worker fetches and stores them.
    if (path.startsWith('/api/gp-fetch/') && request.method === 'POST') {
      if (!authenticate(request)) return jsonResponse({ error: 'Unauthorized' }, 401);
      const key = 'images/' + path.slice(14);
      try {
        const { url: src, token } = await request.json();
        const okHost = h => h === 'googleusercontent.com' || h.endsWith('.googleusercontent.com');
        let u = new URL(src);
        if (u.protocol !== 'https:' || !okHost(u.hostname)) return jsonResponse({ error: 'Bad source' }, 400);
        const auth = { Authorization: 'Bearer ' + token };
        let res = await fetch(u.toString(), { headers: auth, redirect: 'manual' });
        for (let hops = 0; res.status >= 300 && res.status < 400 && hops < 5; hops++) {
          u = new URL(res.headers.get('Location'), u);
          if (u.protocol !== 'https:' || !okHost(u.hostname)) return jsonResponse({ error: 'Bad redirect' }, 400);
          res = await fetch(u.toString(), { headers: auth, redirect: 'manual' });
        }
        if (!res.ok) return jsonResponse({ error: 'Google download failed (' + res.status + ') — if the video is new, Google may still be processing it; try again in a few minutes' }, 502);
        let ct = (res.headers.get('Content-Type') || 'video/mp4').split(';')[0];
        if (ct === 'video/quicktime' || !/^video\//.test(ct)) ct = 'video/mp4'; // lets Chrome play iPhone .mov files
        const len = parseInt(res.headers.get('Content-Length') || '', 10);
        let body = res.body;
        if (len > 0) { const fl = new FixedLengthStream(len); res.body.pipeTo(fl.writable); body = fl.readable; }
        else body = await res.arrayBuffer();
        await env.IMAGES.put(key, body, { httpMetadata: { contentType: ct } });
        return jsonResponse({ ok: true, url: '/' + key });
      } catch (e) {
        return jsonResponse({ error: e.message }, 500);
      }
    }

    // DELETE /api/file/<path under images/> — removes a photo or video from storage
    if (path.startsWith('/api/file/') && request.method === 'DELETE') {
      if (!authenticate(request)) return jsonResponse({ error: 'Unauthorized' }, 401);
      const rel = decodeURIComponent(path.slice(10));
      if (!rel || rel.includes('..')) return jsonResponse({ error: 'Bad path' }, 400);
      await env.IMAGES.delete('images/' + rel);
      return jsonResponse({ ok: true });
    }

    // Large uploads (videos) in chunks, via R2 multipart upload
    if (path.startsWith('/api/upload-mp/')) {
      if (!authenticate(request)) return jsonResponse({ error: 'Unauthorized' }, 401);
      const rest = path.slice(15);
      const action = rest.split('/')[0];
      const key = 'images/' + rest.slice(action.length + 1);
      const uploadId = url.searchParams.get('uploadId');
      try {
        if (action === 'create' && request.method === 'POST') {
          const ct = request.headers.get('X-File-Type') || 'video/mp4';
          const mp = await env.IMAGES.createMultipartUpload(key, { httpMetadata: { contentType: ct } });
          return jsonResponse({ uploadId: mp.uploadId, key: mp.key });
        }
        if (action === 'part' && request.method === 'PUT') {
          const n = parseInt(url.searchParams.get('part'), 10);
          const part = await env.IMAGES.resumeMultipartUpload(key, uploadId).uploadPart(n, request.body);
          return jsonResponse(part);
        }
        if (action === 'complete' && request.method === 'POST') {
          const { parts } = await request.json();
          await env.IMAGES.resumeMultipartUpload(key, uploadId).complete(parts);
          return jsonResponse({ ok: true, url: '/' + key });
        }
        if (action === 'abort' && request.method === 'POST') {
          await env.IMAGES.resumeMultipartUpload(key, uploadId).abort();
          return jsonResponse({ ok: true });
        }
      } catch (e) {
        return jsonResponse({ error: e.message }, 500);
      }
      return jsonResponse({ error: 'Bad request' }, 400);
    }

    if (path.startsWith('/api/upload/') && request.method === 'POST') {
      if (!authenticate(request)) return jsonResponse({ error: 'Unauthorized' }, 401);
      const uploadPath = path.slice(12);
      const filename = uploadPath.split('/').pop();
      const isHeic = /\.(heic|heif)$/i.test(filename);
      let key = 'images/' + uploadPath;
      let contentType = request.headers.get('Content-Type') || 'image/jpeg';

      if (isHeic) {
        const rawBytes = await request.arrayBuffer();
        const tempKey = 'images/_heic_tmp/' + Date.now() + '_' + filename;
        await env.IMAGES.put(tempKey, rawBytes, { httpMetadata: { contentType: 'image/heic' } });

        try {
          const origin = new URL(request.url).origin;
          const converted = await fetch(origin + '/' + tempKey, {
            cf: { image: { format: 'jpeg', quality: 85 } }
          });
          if (converted.ok && (converted.headers.get('content-type') || '').includes('jpeg')) {
            const jpegBytes = await converted.arrayBuffer();
            if (jpegBytes.byteLength > 10000) {
              key = key.replace(/\.(heic|heif)$/i, '.jpg');
              contentType = 'image/jpeg';
              await env.IMAGES.put(key, jpegBytes, { httpMetadata: { contentType } });
              await env.IMAGES.delete(tempKey);
              return jsonResponse({ ok: true, url: '/' + key, converted: true });
            }
          }
        } catch (e) {}

        // CF Image Resizing unavailable — store HEIC as-is
        await env.IMAGES.put(key, rawBytes, { httpMetadata: { contentType: 'image/heic' } });
        await env.IMAGES.delete(tempKey);
        return jsonResponse({ ok: true, url: '/' + key, converted: false });
      }

      await env.IMAGES.put(key, request.body, { httpMetadata: { contentType } });
      return jsonResponse({ ok: true, url: '/' + key });
    }

    // ── PAGE ROUTES ──────────────────────────────────────────────

    // PWA manifest + icon
    if (path === '/admin-manifest.json') {
      const manifest = JSON.stringify({
        name: 'Brodies Admin',
        short_name: 'Brodies',
        start_url: '/admin',
        display: 'standalone',
        background_color: '#f9f7f3',
        theme_color: '#8b3a2a',
        icons: [{ src: '/admin-icon.png', sizes: '180x180', type: 'image/png' }]
      });
      return new Response(manifest, { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' } });
    }
    if (path === '/admin-icon.png') {
      const obj = await env.IMAGES.get('admin-icon.png');
      if (obj) return new Response(obj.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } });
    }

    // Serve admin UI from KV
    if (path === '/admin' || path === '/admin/' || path === '/admin/index.html' || path === '/admin.html') {
      const adminHtml = await env.CONTENT.get('admin:html');
      if (adminHtml) return htmlResponse(adminHtml, 200, true);
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Admin not found', { status: 404 });
    }

    // Serve trip pages dynamically
    if (path.startsWith('/trips/')) {
      const parts = path.slice(7).replace(/\.html$/, '').split('/').filter(Boolean);
      const tripSlug = parts[0];
      const sectionSlug = parts[1];
      const trip = await env.CONTENT.get('trip:' + tripSlug, { type: 'json' });
      if (!trip) return new Response('Trip not found', { status: 404 });
      try {
        if (sectionSlug) {
          return htmlResponse(renderSectionPage(trip, tripSlug, sectionSlug));
        } else {
          return htmlResponse(renderTripIndexPage(trip, tripSlug));
        }
      } catch (err) {
        return htmlResponse(`<pre style="padding:2rem;font-family:monospace">Error for ${tripSlug}:\n${err.message}\n${err.stack}</pre>`, 500);
      }
    }

    // Serve cocktails index
    if (path === '/cocktails' || path === '/cocktails/' || path === '/cocktails/index.html') {
      const index = await env.CONTENT.get('cocktails:index', { type: 'json' }) || [];
      const cocktails = await Promise.all(index.map(s => env.CONTENT.get('cocktail:' + s, { type: 'json' })));
      return htmlResponse(renderCocktailsIndex(cocktails.filter(Boolean)));
    }

    // Serve individual cocktail pages
    if (path.startsWith('/cocktails/')) {
      const slug = path.slice(11).replace('.html', '');
      const cocktail = await env.CONTENT.get('cocktail:' + slug, { type: 'json' });
      if (!cocktail) return new Response('Cocktail not found', { status: 404 });
      return htmlResponse(renderCocktailPage(cocktail));
    }

    // Serve homepage dynamically
    if (path === '/' || path === '/index.html') {
      try {
        const index = await env.CONTENT.get('trips:index', { type: 'json' }) || [];
        const trips = await Promise.all(index.map(slug => env.CONTENT.get('trip:' + slug, { type: 'json' })));
        const validTrips = trips.filter(Boolean);
        return htmlResponse(renderHomepage(validTrips));
      } catch (err) {
        if (env.ASSETS) return env.ASSETS.fetch(request);
        return new Response('Error rendering homepage: ' + err.message, { status: 500 });
      }
    }

    // All other routes — serve from static assets (Pages)
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  }
};

function renderHomepage(trips) {
  // Group trips by year, descending
  const byYear = {};
  const planTrips = [];
  for (const trip of trips) {
    if (trip.status === 'planning') {
      planTrips.push(trip);
    } else {
      const yr = trip.year || 'Unknown';
      if (!byYear[yr]) byYear[yr] = [];
      byYear[yr].push(trip);
    }
  }
  // Sort trips within each year by startDate desc, then by index order
  for (const yr of Object.keys(byYear)) {
    byYear[yr].sort((a, b) => {
      if (a.startDate && b.startDate) return b.startDate.localeCompare(a.startDate);
      if (a.startDate) return -1;
      if (b.startDate) return 1;
      return 0;
    });
  }
  const years = Object.keys(byYear).sort((a, b) => Number(b) - Number(a));
  const publishedTrips = trips.filter(t => t.status !== 'planning');
  const totalTrips = publishedTrips.length;
  const uniqueCountries = new Set(publishedTrips.map(t => t.country).filter(Boolean)).size;
  const yearRange = years.length > 0 ? `${years[years.length - 1]} – ${years[0]}` : '';

  // Build timeline HTML
  const timelineHtml = years.map((yr, i) => {
    const yTrips = byYear[yr];
    const cards = yTrips.map(trip => {
      const slug = trip.slug || '';
      const img = trip.thumbnail
        ? `<img class="thumb-img" src="${escHtml(trip.thumbnail)}" alt="${escHtml(trip.name)}">`
        : `<div class="thumb-ph">${escHtml(getCountryCode(trip.country || trip.city || ''))}</div>`;
      const meta = trip.meta || trip.city || trip.country || '';
      const dateStr = formatDateRange(trip.startDate, trip.endDate);
      const metaLine = [dateStr, meta].filter(Boolean).join(' · ');
      return `<a class="thumb-card" href="/trips/${escHtml(slug)}">
        ${img}
        <div class="thumb-label">
          <div class="thumb-name">${escHtml(trip.name)}</div>
          ${metaLine ? `<div class="thumb-meta">${escHtml(metaLine)}</div>` : ''}
        </div>
      </a>`;
    }).join('');
    const isLast = i === years.length - 1 && planTrips.length === 0;
    return `<div class="year-group">
      <div class="year-spine"><div class="year-dot"></div>${isLast ? '' : '<div class="year-line"></div>'}</div>
      <div class="year-body">
        <div class="year-label">${escHtml(String(yr))}</div>
        <span class="year-count">${yTrips.length} trip${yTrips.length !== 1 ? 's' : ''}</span>
        <div class="thumb-strip">${cards}</div>
      </div>
    </div>`;
  }).join('');

  // Plans tab
  const plansHtml = planTrips.map(trip => {
    const slug = trip.slug || '';
    const img = trip.thumbnail
      ? `<img class="plan-img" src="${escHtml(trip.thumbnail)}" alt="${escHtml(trip.name)}">`
      : `<div class="plan-ph">${escHtml(getCountryCode(trip.country || ''))}</div>`;
    const meta = trip.city || trip.country || '';
    return `<a class="plan-card" href="/trips/${escHtml(slug)}">
      ${img}
      <div class="plan-label">
        <div class="plan-name">${escHtml(trip.name)}</div>
        <div class="plan-meta">Planning${meta ? ' · ' + meta : ''}</div>
      </div>
    </a>`;
  }).join('');

  // Map markers JS
  const mapTripsJs = trips.map(trip => {
    const lat = trip.lat || 0;
    const lng = trip.lng || 0;
    const img = trip.thumbnail ? trip.thumbnail : '';
    const slug = trip.slug || '';
    const meta = trip.meta || trip.city || trip.country || '';
    const plan = trip.status === 'planning';
    return `{name:${JSON.stringify(trip.name)},meta:${JSON.stringify(meta)},lat:${lat},lng:${lng},url:"/trips/${slug}",img:${JSON.stringify(img)},plan:${plan}}`;
  }).join(',\n      ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>The Brodies</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap">
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { --cream:#f9f7f3; --ink:#1a1a18; --muted:#7a7a72; --border:#e0ddd8; --accent:#8b3a2a; --gold:#c9a84c; }
    html { scroll-behavior: smooth; }
    body { font-family:'Jost',sans-serif; background:var(--cream); color:var(--ink); font-weight:300; }
    nav { position:fixed; top:0; left:0; right:0; z-index:200; display:flex; justify-content:space-between; align-items:center; padding:1rem 2.5rem; background:rgba(249,247,243,0.95); backdrop-filter:blur(10px); border-bottom:1px solid var(--border); }
    .nav-brand { font-family:'Cormorant Garamond',serif; font-size:1rem; font-weight:600; letter-spacing:0.2em; text-transform:uppercase; text-decoration:none; color:var(--ink); }
    .nav-links { display:flex; gap:2rem; list-style:none; }
    .nav-links a { font-size:0.68rem; letter-spacing:0.14em; text-transform:uppercase; text-decoration:none; color:var(--muted); transition:color 0.2s; }
    .nav-links a:hover { color:var(--ink); }
    .page-wrap { max-width:900px; margin:0 auto; padding:6rem 2rem 2rem; }
    .site-header { display:flex; align-items:center; gap:2rem; padding:2rem 0 1.8rem; border-bottom:1px solid var(--border); margin-bottom:0; }
    .header-photo { width:130px; height:130px; flex-shrink:0; border-radius:6px; overflow:hidden; border:1px solid var(--border); }
    .header-photo img { width:100%; height:100%; object-fit:cover; display:block; }
    .header-text { flex:1; }
    .header-text h1 { font-family:'Cormorant Garamond',serif; font-size:clamp(1.5rem,3vw,2rem); font-weight:300; line-height:1.2; color:var(--ink); margin-bottom:0.4rem; }
    .header-text p { font-size:0.78rem; color:var(--muted); line-height:1.6; margin-bottom:0.9rem; }
    .header-stats { display:flex; flex-wrap:wrap; gap:0.5rem; }
    .stat-pill { font-size:0.62rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--muted); border:1px solid var(--border); padding:0.2rem 0.7rem; border-radius:20px; }
    .tabs { display:flex; align-items:center; border-bottom:1px solid var(--border); margin-bottom:2rem; }
    .tabs-right { margin-left:auto; }
    .tab-btn { font-family:'Jost',sans-serif; font-size:0.7rem; font-weight:400; letter-spacing:0.12em; text-transform:uppercase; padding:0.9rem 1.4rem; background:none; border:none; border-bottom:2px solid transparent; margin-bottom:-1px; color:var(--muted); cursor:pointer; transition:all 0.2s; }
    .tab-btn.active { color:var(--accent); border-bottom-color:var(--accent); font-weight:500; }
    .tab-btn:hover:not(.active) { color:var(--ink); }
    .tab-link { font-family:'Jost',sans-serif; font-size:0.7rem; font-weight:400; letter-spacing:0.12em; text-transform:uppercase; padding:0.9rem 1.4rem; color:var(--muted); text-decoration:none; transition:color 0.2s; display:inline-block; }
    .tab-link:hover { color:var(--ink); }
    .year-group { display:flex; margin-bottom:2.5rem; }
    .year-spine { display:flex; flex-direction:column; align-items:center; width:14px; flex-shrink:0; padding-top:4px; }
    .year-dot { width:7px; height:7px; border-radius:50%; background:var(--accent); flex-shrink:0; margin-top:10px; }
    .year-line { width:1px; background:var(--border); flex:1; margin-top:5px; min-height:12px; }
    .year-body { flex:1; padding-left:1.1rem; }
    .year-label { font-family:'Cormorant Garamond',serif; font-size:1.7rem; font-weight:300; line-height:1; margin-bottom:0.15rem; }
    .year-count { font-size:0.55rem; letter-spacing:0.14em; text-transform:uppercase; color:var(--muted); display:block; margin-bottom:0.9rem; }
    .thumb-strip { display:grid; grid-template-columns:repeat(auto-fill,minmax(90px,1fr)); gap:0.6rem; }
    .thumb-card { text-decoration:none; color:inherit; display:flex; flex-direction:column; transition:opacity 0.2s; }
    .thumb-card:hover { opacity:0.78; }
    .thumb-card:hover .thumb-name { color:var(--accent); }
    .thumb-img { width:100%; aspect-ratio:1/1; object-fit:cover; display:block; border-radius:3px; }
    .thumb-ph { width:100%; aspect-ratio:1/1; display:flex; align-items:center; justify-content:center; background:#edeae5; font-size:0.6rem; letter-spacing:0.1em; color:var(--muted); border-radius:3px; }
    .thumb-label { padding:0.3rem 0 0; }
    .thumb-name { font-family:'Cormorant Garamond',serif; font-size:0.82rem; font-weight:400; line-height:1.2; transition:color 0.18s; }
    .thumb-meta { font-size:0.55rem; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); margin-top:0.1rem; }
    #view-map { display:none; }
    #map-container { height:520px; border-radius:4px; overflow:hidden; border:1px solid var(--border); margin-bottom:2rem; }
    .leaflet-popup-content { margin:0; padding:0; }
    #map-container .leaflet-tile-pane { filter: grayscale(0.75) sepia(0.12) brightness(1.05) contrast(0.9); }
    .map-popup { display:block; text-decoration:none; color:inherit; width:160px; }
    .map-popup-img { width:100%; height:90px; object-fit:cover; display:block; }
    .map-popup-ph { width:100%; height:90px; background:#edeae5; display:flex; align-items:center; justify-content:center; font-size:0.7rem; color:var(--muted); letter-spacing:0.1em; }
    .map-popup-name { font-family:'Cormorant Garamond',serif; font-size:1rem; font-weight:400; padding:0.5rem 0.7rem 0.1rem; }
    .map-popup-meta { font-size:0.62rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--muted); padding:0 0.7rem 0.3rem; }
    .map-popup-go { display:block; font-size:0.62rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--accent); padding:0.3rem 0.7rem 0.6rem; }
    #view-plans { display:none; }
    .plans-intro { font-size:0.75rem; color:var(--muted); letter-spacing:0.06em; margin-bottom:1.5rem; }
    .plans-strip { display:grid; grid-template-columns:repeat(auto-fill,minmax(90px,1fr)); gap:0.6rem; }
    .plan-card { text-decoration:none; color:inherit; display:flex; flex-direction:column; transition:opacity 0.2s; }
    .plan-card:hover { opacity:0.78; }
    .plan-img { width:100%; aspect-ratio:1/1; object-fit:cover; display:block; border-radius:3px; outline:2px solid var(--gold); outline-offset:2px; }
    .plan-ph { width:100%; aspect-ratio:1/1; display:flex; align-items:center; justify-content:center; background:#edeae5; font-size:0.6rem; letter-spacing:0.1em; color:var(--muted); border-radius:3px; outline:2px solid var(--gold); outline-offset:2px; }
    .plan-label { padding:0.3rem 0 0; }
    .plan-name { font-family:'Cormorant Garamond',serif; font-size:0.82rem; font-weight:400; line-height:1.2; }
    .plan-meta { font-size:0.55rem; letter-spacing:0.08em; text-transform:uppercase; color:var(--gold); margin-top:0.1rem; }
    footer { text-align:center; padding:2rem; font-size:0.62rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--muted); border-top:1px solid var(--border); }
    @media(max-width:640px) { .page-wrap { padding:5rem 1.2rem 1.5rem; } nav { padding:0.9rem 1.2rem; } .site-header { gap:1.2rem; padding:1.5rem 0 1.4rem; } .header-photo { width:90px; height:90px; } .header-text h1 { font-size:1.3rem; } .thumb-strip { grid-template-columns:repeat(auto-fill,minmax(72px,1fr)); gap:0.45rem; } .plans-strip { grid-template-columns:repeat(auto-fill,minmax(72px,1fr)); gap:0.45rem; } #map-container { height:340px; } }
  </style>
</head>
<body>
<nav id="main-nav">
  <a class="nav-brand" href="/">The Brodies</a>
  <ul class="nav-links">
    <li><a href="#trips">Trips</a></li>
    <li><a href="/cocktails/">Cocktails</a></li>
    <li><a href="/admin" title="Admin" style="font-size:0.9rem;opacity:0.35;line-height:1;">&#9881;</a></li>
  </ul>
</nav>

<div class="page-wrap" id="trips">
  <header class="site-header">
    <div class="header-photo">
      <img src="/images/family-italy.jpg" alt="The Brodies">
    </div>
    <div class="header-text">
      <h1>Adventures around the world</h1>
      <p>Evan, Caroline, Charlotte, Travis, Sophia, Hunter — and the growing crew</p>
      <div class="header-stats">
        <span class="stat-pill">${totalTrips} trips</span>
        <span class="stat-pill">${yearRange}</span>
        <span class="stat-pill">${uniqueCountries} countries</span>
      </div>
    </div>
  </header>

  <div class="tabs">
    <button class="tab-btn active" id="tab-timeline" onclick="showTab('timeline')">Timeline</button>
    <button class="tab-btn" id="tab-map" onclick="showTab('map')">Map</button>
    <button class="tab-btn" id="tab-plans" onclick="showTab('plans')">Plans</button>
    <div class="tabs-right">
      <a class="tab-link" href="/cocktails/">Cocktails</a>
    </div>
  </div>

  <div id="view-timeline">
    ${timelineHtml}
  </div>

  <div id="view-map">
    <div id="map-container"></div>
  </div>

  <div id="view-plans">
    <p class="plans-intro">Trips we're thinking about — not yet confirmed</p>
    <div class="plans-strip">${plansHtml}</div>
  </div>
</div>

<footer>&copy; The Brodies &nbsp;&middot;&nbsp; Adventures around the world</footer>

<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
  let mapInitialized = false;
  function showTab(name) {
    ['timeline','map','plans'].forEach(function(t) {
      document.getElementById('view-' + t).style.display = t === name ? 'block' : 'none';
      document.getElementById('tab-' + t).classList.toggle('active', t === name);
    });
    if (name === 'map' && !mapInitialized) initMap();
  }
  function initMap() {
    mapInitialized = true;
    var map = L.map('map-container', { zoomControl:true, scrollWheelZoom:false }).setView([30,15], 2);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom:19
    }).addTo(map);
    var trips = [
      ${mapTripsJs}
    ];
    function makeIcon(plan) {
      var color = plan ? '#c9a84c' : '#8b3a2a';
      return L.divIcon({ className:'', html:'<div style="width:11px;height:11px;border-radius:50%;background:'+color+';border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.3)"></div>', iconSize:[11,11], iconAnchor:[5,5], popupAnchor:[0,-10] });
    }
    trips.forEach(function(t) {
      if (!t.lat && !t.lng) return;
      var marker = L.marker([t.lat, t.lng], { icon:makeIcon(t.plan) }).addTo(map);
      var imgHtml = t.img ? '<img class="map-popup-img" src="'+t.img+'" alt="'+t.name+'">' : '<div class="map-popup-ph">'+t.name+'</div>';
      marker.bindPopup('<a class="map-popup" href="'+t.url+'">'+imgHtml+'<div class="map-popup-name">'+t.name+'</div><div class="map-popup-meta">'+t.meta+'</div><span class="map-popup-go">View trip →</span></a>', { maxWidth:180 });
    });
  }
</script>
</body>
</html>`;
}

function renderCocktailsIndex(cocktails) {
  const cards = cocktails.map(c => `
    <a class="cocktail-card" href="/cocktails/${escHtml(c.slug)}">
      <div class="cocktail-name">${escHtml(c.name)}</div>
      <div class="cocktail-ingredients">${escHtml(c.preview || '')}</div>
      <span class="cocktail-link">View recipe</span>
    </a>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Cocktails — The Brodies</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { --cream:#f9f7f3; --ink:#1a1a18; --muted:#7a7a72; --border:#e0ddd8; --accent:#8b3a2a; }
    body { font-family:'Jost',sans-serif; background:var(--cream); color:var(--ink); font-weight:300; }
    nav { position:fixed; top:0; left:0; right:0; z-index:100; display:flex; justify-content:space-between; align-items:center; padding:1.4rem 3rem; background:rgba(249,247,243,0.92); backdrop-filter:blur(8px); border-bottom:1px solid var(--border); }
    .nav-brand { font-family:'Cormorant Garamond',serif; font-size:1.1rem; font-weight:600; letter-spacing:0.18em; text-transform:uppercase; text-decoration:none; color:var(--ink); }
    .nav-links { display:flex; gap:2.5rem; list-style:none; }
    .nav-links a { font-size:0.75rem; letter-spacing:0.12em; text-transform:uppercase; text-decoration:none; color:var(--muted); transition:color 0.2s; }
    .nav-links a:hover { color:var(--ink); }
    .hero { padding:120px 2rem 3rem; max-width:900px; margin:0 auto; }
    .back-link { font-size:0.7rem; letter-spacing:0.12em; text-transform:uppercase; color:var(--muted); text-decoration:none; display:inline-flex; align-items:center; gap:0.4rem; margin-bottom:2.5rem; }
    .back-link:hover { color:var(--ink); }
    .page-title { font-family:'Cormorant Garamond',serif; font-size:clamp(2.5rem,7vw,5rem); font-weight:300; line-height:1; margin-bottom:0.75rem; }
    .page-subtitle { font-size:0.75rem; letter-spacing:0.15em; text-transform:uppercase; color:var(--muted); }
    .cocktails-grid { max-width:900px; margin:0 auto; padding:3rem 2rem 5rem; display:grid; grid-template-columns:repeat(auto-fill,minmax(300px,1fr)); gap:1.5rem; }
    .cocktail-card { display:block; text-decoration:none; color:inherit; border:1px solid var(--border); background:#fff; padding:2rem; transition:transform 0.25s ease,box-shadow 0.25s ease; }
    .cocktail-card:hover { transform:translateY(-3px); box-shadow:0 12px 40px rgba(26,26,24,0.1); }
    .cocktail-name { font-family:'Cormorant Garamond',serif; font-size:1.8rem; font-weight:400; margin-bottom:0.5rem; }
    .cocktail-ingredients { font-size:0.8rem; color:var(--muted); line-height:1.7; margin-bottom:1rem; }
    .cocktail-link { font-size:0.7rem; letter-spacing:0.12em; text-transform:uppercase; color:var(--accent); border-bottom:1px solid currentColor; padding-bottom:1px; }
    footer { text-align:center; padding:2.5rem; font-size:0.7rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--muted); border-top:1px solid var(--border); }
  </style>
</head>
<body>
<nav>
  <a class="nav-brand" href="/">The Brodies</a>
  <ul class="nav-links">
    <li><a href="/">Home</a></li>
    <li><a href="/#trips">Trips</a></li>
    <li><a href="/cocktails/">Cocktails</a></li>
  </ul>
</nav>
<div class="hero">
  <a class="back-link" href="/">← Home</a>
  <h1 class="page-title">Cocktails</h1>
  <p class="page-subtitle">Favorite recipes from home and abroad</p>
</div>
<div class="cocktails-grid">${cards}</div>
<footer>&copy; The Brodies &nbsp;&middot;&nbsp; Adventures around the world</footer>
</body>
</html>`;
}

function renderCocktailPage(cocktail) {
  const ingredients = (cocktail.ingredients || []).map(i => `<li>${escHtml(i)}</li>`).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(cocktail.name)} — The Brodies</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { --cream:#f9f7f3; --ink:#1a1a18; --muted:#7a7a72; --border:#e0ddd8; --accent:#8b3a2a; }
    body { font-family:'Jost',sans-serif; background:var(--cream); color:var(--ink); font-weight:300; }
    nav { position:fixed; top:0; left:0; right:0; z-index:100; display:flex; justify-content:space-between; align-items:center; padding:1.4rem 3rem; background:rgba(249,247,243,0.92); backdrop-filter:blur(8px); border-bottom:1px solid var(--border); }
    .nav-brand { font-family:'Cormorant Garamond',serif; font-size:1.1rem; font-weight:600; letter-spacing:0.18em; text-transform:uppercase; text-decoration:none; color:var(--ink); }
    .nav-links { display:flex; gap:2.5rem; list-style:none; }
    .nav-links a { font-size:0.75rem; letter-spacing:0.12em; text-transform:uppercase; text-decoration:none; color:var(--muted); transition:color 0.2s; }
    .nav-links a:hover { color:var(--ink); }
    .content { max-width:680px; margin:0 auto; padding:140px 2rem 5rem; }
    .back-link { font-size:0.7rem; letter-spacing:0.12em; text-transform:uppercase; color:var(--muted); text-decoration:none; display:inline-flex; align-items:center; gap:0.4rem; margin-bottom:2.5rem; }
    .back-link:hover { color:var(--ink); }
    .recipe-title { font-family:'Cormorant Garamond',serif; font-size:clamp(2rem,6vw,4rem); font-weight:300; line-height:1; margin-bottom:2.5rem; }
    .ingredients { background:#fff; border:1px solid var(--border); padding:1.75rem 2rem; margin-bottom:2rem; }
    .section-label { font-size:0.65rem; letter-spacing:0.2em; text-transform:uppercase; color:var(--accent); margin-bottom:1rem; }
    .ingredients ul { list-style:none; }
    .ingredients li { font-size:0.95rem; line-height:1.7; padding:0.4rem 0; border-bottom:1px solid var(--border); }
    .ingredients li:last-child { border-bottom:none; }
    .method-title { font-size:0.65rem; letter-spacing:0.2em; text-transform:uppercase; color:var(--accent); margin-bottom:1rem; }
    .method p { font-size:1rem; line-height:1.85; color:var(--ink); }
    footer { text-align:center; padding:2.5rem; font-size:0.7rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--muted); border-top:1px solid var(--border); margin-top:4rem; }
  </style>
</head>
<body>
<nav>
  <a class="nav-brand" href="/">The Brodies</a>
  <ul class="nav-links">
    <li><a href="/">Home</a></li>
    <li><a href="/#trips">Trips</a></li>
    <li><a href="/cocktails/">Cocktails</a></li>
  </ul>
</nav>
<div class="content">
  <a class="back-link" href="/cocktails/">← Cocktails</a>
  <h1 class="recipe-title">${escHtml(cocktail.name)}</h1>
  <div class="ingredients">
    <div class="section-label">Ingredients</div>
    <ul>${ingredients}</ul>
  </div>
  <div class="method">
    <div class="method-title">Method</div>
    <p>${escHtml(cocktail.method || '')}</p>
  </div>
</div>
<footer>&copy; The Brodies &nbsp;&middot;&nbsp; Adventures around the world</footer>
</body>
</html>`;
}

function getCountryCode(str) {
  const map = {
    'United Kingdom': 'UK', 'England': 'GB', 'Scotland': 'GB', 'United States': 'US',
    'France': 'FR', 'Greece': 'GR', 'Italy': 'IT', 'Spain': 'ES', 'Portugal': 'PT',
    'Japan': 'JP', 'Thailand': 'TH', 'Cambodia': 'KH', 'Iceland': 'IS', 'Ireland': 'IE',
    'Canada': 'CA', 'Mexico': 'MX', 'Belize': 'BZ', 'Sweden': 'SE', 'Switzerland': 'CH',
    'Puerto Rico': 'PR', 'Multiple': '🌍'
  };
  return map[str] || str.slice(0, 2).toUpperCase();
}

function renderTripPage(trip, slug) {
  const sectionsRaw = trip.sections || [];
  const sectionsArr = Array.isArray(sectionsRaw) ? sectionsRaw : [sectionsRaw];
  const sections = sectionsArr.filter(Boolean).map(section => `
    <section class="trip-section">
      <h2 class="city-name">${escHtml(section.title)}</h2>
      ${section.notes ? `<div class="section-notes">${escHtml(section.notes).replace(/\n/g, '<br>')}</div>` : ''}
      <div class="photo-grid">
        ${(Array.isArray(section.photos) ? section.photos : section.photos ? [section.photos] : []).filter(Boolean).map(photo => {
          const isVideo = /\.(mp4|mov|webm|m4v)$/i.test(photo.src);
          const cap = photo.caption ? `<figcaption>${escHtml(photo.caption)}</figcaption>` : '';
          if (isVideo) return `<figure class="photo-item" onclick="openVideo('${escHtml(photo.src)}')" style="cursor:pointer"><video src="${escHtml(photo.src)}" muted loop playsinline preload="metadata" style="width:100%;height:200px;object-fit:cover;display:block" onmouseenter="this.play()" onmouseleave="this.pause()"></video>${cap}</figure>`;
          return `<figure class="photo-item" onclick="openLightbox('${escHtml(photo.src)}')" ><img src="${escHtml(photo.src)}" alt="${escHtml(photo.caption || '')}" loading="lazy">${cap}</figure>`;
        }).join('')}
      </div>
    </section>
  `).join('');

  const statusBadge = trip.status === 'planning'
    ? `<span class="badge-plan">Planning</span>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(trip.name)} — The Brodies</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { --cream:#f9f7f3; --ink:#1a1a18; --muted:#7a7a72; --border:#e0ddd8; --accent:#8b3a2a; --gold:#c9a84c; }
    body { font-family:'Jost',sans-serif; background:var(--cream); color:var(--ink); font-weight:300; }
    nav { position:fixed; top:0; left:0; right:0; z-index:200; display:flex; justify-content:space-between; align-items:center; padding:1rem 2.5rem; background:rgba(249,247,243,0.95); backdrop-filter:blur(10px); border-bottom:1px solid var(--border); }
    .nav-brand { font-family:'Cormorant Garamond',serif; font-size:1rem; font-weight:600; letter-spacing:0.2em; text-transform:uppercase; text-decoration:none; color:var(--ink); }
    .nav-links { display:flex; gap:2rem; list-style:none; }
    .nav-links a { font-size:0.68rem; letter-spacing:0.14em; text-transform:uppercase; text-decoration:none; color:var(--muted); transition:color 0.2s; }
    .nav-links a:hover { color:var(--ink); }
    .trip-hero { position:relative; height:35vh; min-height:200px; background:var(--ink) center/cover no-repeat; margin-top:56px; display:flex; align-items:flex-end; }
    .trip-hero-overlay { position:absolute; inset:0; background:linear-gradient(to top, rgba(16,14,12,0.75) 0%, rgba(16,14,12,0.1) 50%, transparent 100%); }
    .trip-hero-text { position:relative; z-index:2; padding:2.5rem 3rem; }
    .trip-hero-text h1 { font-family:'Cormorant Garamond',serif; font-size:clamp(2.5rem,6vw,4.5rem); font-weight:300; color:#fff; line-height:1; border-left:2px solid var(--accent); padding-left:1rem; }
    .trip-hero-text p { margin-top:0.6rem; padding-left:1.1rem; font-size:0.65rem; letter-spacing:0.22em; text-transform:uppercase; color:rgba(255,255,255,0.55); }
    .badge-plan { font-size:0.5rem; letter-spacing:0.1em; text-transform:uppercase; background:var(--gold); color:#fff; padding:2px 6px; vertical-align:middle; margin-left:0.6rem; border-radius:2px; }
    .trip-main { max-width:1100px; margin:0 auto; padding:3rem 2rem 5rem; }
    .trip-notes { background:#fff; border:1px solid var(--border); border-radius:4px; padding:1.5rem 2rem; margin-bottom:3rem; font-size:0.82rem; line-height:1.8; color:var(--ink); }
    .trip-section { margin-bottom:3.5rem; }
    .city-name { font-family:'Cormorant Garamond',serif; font-size:1.8rem; font-weight:300; margin-bottom:1.2rem; padding-bottom:0.5rem; border-bottom:1px solid var(--border); }
    .photo-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:0.75rem; }
    .photo-item { cursor:pointer; overflow:hidden; border-radius:2px; }
    .photo-item img { width:100%; height:200px; object-fit:cover; display:block; transition:opacity 0.2s; }
    .photo-item:hover img { opacity:0.88; }
    .photo-item figcaption { font-size:0.68rem; letter-spacing:0.06em; color:var(--ink); padding:0.35rem 0.1rem; }
    .section-notes { font-size:0.88rem; line-height:1.8; color:var(--ink); margin-bottom:1.5rem; white-space:pre-wrap; }
    footer { text-align:center; padding:2rem; font-size:0.62rem; letter-spacing:0.1em; text-transform:uppercase; color:var(--muted); border-top:1px solid var(--border); margin-top:3rem; }
    .lightbox { display:none; position:fixed; inset:0; background:rgba(0,0,0,0.92); z-index:1000; align-items:center; justify-content:center; }
    .lightbox.active { display:flex; }
    .lightbox img { max-width:90vw; max-height:90vh; object-fit:contain; }
    .lb-close,.lb-prev,.lb-next { position:absolute; background:none; border:none; color:#fff; font-size:2rem; cursor:pointer; padding:1rem; opacity:0.7; transition:opacity 0.2s; }
    .lb-close:hover,.lb-prev:hover,.lb-next:hover { opacity:1; }
    .lb-close { top:1rem; right:1.5rem; font-size:2.5rem; }
    .lb-prev { left:1rem; font-size:3rem; }
    .lb-next { right:1rem; font-size:3rem; }
    .edit-fab { display:none; position:fixed; bottom:1.5rem; right:1.5rem; z-index:500; background:var(--accent); color:#fff; border:none; border-radius:50px; padding:0.65rem 1.1rem; font-family:'Jost',sans-serif; font-size:0.72rem; font-weight:500; letter-spacing:0.08em; text-transform:uppercase; cursor:pointer; box-shadow:0 4px 16px rgba(0,0,0,0.25); text-decoration:none; }
    @media(max-width:640px) { nav { padding:0.9rem 1.2rem; } .trip-hero-text { padding:1.5rem; } .trip-main { padding:2rem 1.2rem 4rem; } .photo-grid { grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); gap:0.4rem; } .photo-item img { height:140px; } }
  </style>
</head>
<body>
  <nav id="main-nav">
    <a class="nav-brand" href="/">The Brodies</a>
    <ul class="nav-links">
      <li><a href="/">Trips</a></li>
      <li><a href="/cocktails/">Cocktails</a></li>
    </ul>
  </nav>

  <div class="trip-hero" ${trip.thumbnail ? `style="background-image:url('${escHtml(trip.thumbnail)}')"` : ''}>
    <div class="trip-hero-overlay"></div>
    <div class="trip-hero-text">
      <h1>${escHtml(trip.name)}${statusBadge}</h1>
      ${trip.meta ? `<p>${escHtml(trip.meta)}</p>` : ''}
      ${formatDateRange(trip.startDate, trip.endDate) ? `<p style="margin-top:0.3rem">${escHtml(formatDateRange(trip.startDate, trip.endDate))}</p>` : ''}
    </div>
  </div>

  <main class="trip-main">
    ${trip.notes ? `<div class="trip-notes">${trip.notes}</div>` : ''}
    ${sections}
  </main>

  <a class="edit-fab" id="edit-fab" href="/admin?edit=${escHtml(slug || '')}">Edit Trip</a>

  <style>.lightbox{flex-direction:column;gap:0.9rem}.lightbox img{max-height:80vh}#lb-video{max-height:78vh!important}.lb-cap{color:#f2efe9;font-family:'Jost',sans-serif;font-size:0.95rem;letter-spacing:0.03em;line-height:1.5;text-align:center;max-width:min(760px,86vw);padding:0 1rem}.lb-cap:empty{display:none}</style>
  <div id="lightbox" class="lightbox" onclick="closeLightbox()">
    <button class="lb-close" onclick="closeLightbox()">×</button>
    <button class="lb-prev" onclick="event.stopPropagation();moveLightbox(-1)">&#8249;</button>
    <img id="lb-img" src="" alt="">
    <div id="lb-cap" class="lb-cap" onclick="event.stopPropagation()"></div>
    <button class="lb-next" onclick="event.stopPropagation();moveLightbox(1)">&#8250;</button>
  </div>

  <footer>&copy; The Brodies</footer>

  <script>
    let lbImages = [], lbIdx = 0;
    function openLightbox(src) {
      const vl = document.getElementById('lb-video');
      if (vl) { vl.pause(); vl.style.display = 'none'; }
      const img = document.getElementById('lb-img');
      img.style.display = '';
      lbImages = Array.from(document.querySelectorAll('.photo-item img')).map(i => i.getAttribute('src'));
      lbIdx = lbImages.indexOf(src);
      if (lbIdx < 0) lbIdx = 0;
      img.src = lbImages[lbIdx];
      document.getElementById('lightbox').classList.add('active');
      document.body.style.overflow = 'hidden';
    }
    function closeLightbox() {
      document.getElementById('lightbox').classList.remove('active');
      document.body.style.overflow = '';
      const vl = document.getElementById('lb-video');
      if (vl) { vl.pause(); vl.remove(); }
    }
    function openVideo(src) {
      const lb = document.getElementById('lightbox');
      let vl = document.getElementById('lb-video');
      if (!vl) {
        vl = document.createElement('video');
        vl.id = 'lb-video';
        vl.controls = true;
        vl.playsinline = true;
        vl.style.cssText = 'width:90vw;max-height:85vh;display:block;margin:auto;background:#000';
        vl.onclick = e => e.stopPropagation();
        document.getElementById('lb-img').insertAdjacentElement('afterend', vl);
      }
      vl.src = src;
      document.getElementById('lb-img').style.display = 'none';
      vl.style.display = 'block';
      lb.classList.add('active');
      document.body.style.overflow = 'hidden';
      vl.play();
    }
    function moveLightbox(dir) {
      lbIdx = (lbIdx + dir + lbImages.length) % lbImages.length;
      document.getElementById('lb-img').src = lbImages[lbIdx];
    }
    document.getElementById('edit-fab').style.display = 'block';
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowLeft') moveLightbox(-1);
      if (e.key === 'ArrowRight') moveLightbox(1);
    });
  </script>
  <script>
    (function(){
      function capFor(src){
        var figs=document.querySelectorAll('.photo-item');
        for(var i=0;i<figs.length;i++){var m=figs[i].querySelector('img,video');if(m&&m.getAttribute('src')===src){var c=figs[i].querySelector('figcaption');return c?c.textContent:'';}}
        return '';
      }
      function setCap(src){var el=document.getElementById('lb-cap');if(el)el.textContent=capFor(src);}
      var oOpen=window.openLightbox,oMove=window.moveLightbox,oVid=window.openVideo;
      window.openLightbox=function(src){oOpen(src);setCap(document.getElementById('lb-img').getAttribute('src'));};
      window.moveLightbox=function(d){
        if(!document.getElementById('lightbox').classList.contains('active'))return;
        var v=document.getElementById('lb-video');
        if(v){v.pause();v.remove();document.getElementById('lb-img').style.display='';}
        if(!lbImages.length){lbImages=Array.from(document.querySelectorAll('.photo-item img')).map(function(i){return i.getAttribute('src');});lbIdx=d>0?-1:0;if(!lbImages.length){closeLightbox();return;}}
        oMove(d);setCap(document.getElementById('lb-img').getAttribute('src'));
      };
      window.openVideo=function(src){oVid(src);setCap(src);};
    })();
  </script>
</body>
</html>`;
}

function toSlug(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
}

function renderTripIndexPage(trip, slug) {
  const sectionsArr = Array.isArray(trip.sections) ? trip.sections : (trip.sections ? [trip.sections] : []);
  const sections = sectionsArr.filter(Boolean);

  const sectionCards = sections.filter(s => s && s.title).map(section => {
    const sSlug = toSlug(section.title);
    let thumb = section.coverImage || '';
    if (!thumb && section.subsections) {
      for (const sub of section.subsections) {
        if (sub.photos && sub.photos.length) { const p=sub.photos[0]; thumb = p.src||(p.key?'/'+p.key:''); break; }
      }
    }
    if (!thumb && section.photos && section.photos.length) { const p=section.photos[0]; thumb = p.src||(p.key?'/'+p.key:''); }
    const imgHtml = thumb
      ? `<div class="sc-img" style="background-image:url('${escHtml(thumb)}')"></div>`
      : `<div class="sc-img sc-ph">${escHtml((section.title||'').slice(0,2).toUpperCase())}</div>`;
    return `<a class="sc-card" href="/trips/${escHtml(slug)}/${escHtml(sSlug)}">
      ${imgHtml}
      <div class="sc-body">
        <div class="sc-title">${escHtml(section.title)}</div>
        <span class="sc-link">Read More →</span>
      </div>
    </a>`;
  }).join('');

  const statusBadge = trip.status === 'planning' ? `<span class="badge-plan">Planning</span>` : '';
  const mapHtml = trip.mapImage
    ? `<div class="trip-map"><img src="${escHtml(trip.mapImage)}" alt="Trip route" loading="lazy"></div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(trip.name)} — The Brodies</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap">
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    :root{--cream:#f9f7f3;--ink:#1a1a18;--muted:#7a7a72;--border:#e0ddd8;--accent:#8b3a2a;--gold:#c9a84c}
    body{font-family:'Jost',sans-serif;background:var(--cream);color:var(--ink);font-weight:300}
    nav{position:fixed;top:0;left:0;right:0;z-index:200;display:flex;justify-content:space-between;align-items:center;padding:1rem 2.5rem;background:rgba(249,247,243,0.95);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
    .nav-brand{font-family:'Cormorant Garamond',serif;font-size:1rem;font-weight:600;letter-spacing:0.2em;text-transform:uppercase;text-decoration:none;color:var(--ink)}
    .nav-links{display:flex;gap:2rem;list-style:none}
    .nav-links a{font-size:0.68rem;letter-spacing:0.14em;text-transform:uppercase;text-decoration:none;color:var(--muted);transition:color 0.2s}
    .nav-links a:hover{color:var(--ink)}
    .trip-hero{position:relative;height:38vh;min-height:220px;background:var(--ink) center/cover no-repeat;margin-top:56px;display:flex;align-items:flex-end}
    .trip-hero-overlay{position:absolute;inset:0;background:linear-gradient(to top,rgba(16,14,12,0.75) 0%,rgba(16,14,12,0.1) 50%,transparent 100%)}
    .trip-hero-text{position:relative;z-index:2;padding:2.5rem 3rem}
    .trip-hero-text h1{font-family:'Cormorant Garamond',serif;font-size:clamp(2.5rem,6vw,4.5rem);font-weight:300;color:#fff;line-height:1;border-left:2px solid var(--accent);padding-left:1rem}
    .trip-hero-text .meta{margin-top:0.6rem;padding-left:1.1rem;font-size:0.65rem;letter-spacing:0.22em;text-transform:uppercase;color:rgba(255,255,255,0.55)}
    .badge-plan{font-size:0.5rem;letter-spacing:0.1em;text-transform:uppercase;background:var(--gold);color:#fff;padding:2px 6px;vertical-align:middle;margin-left:0.6rem;border-radius:2px}
    .trip-main{max-width:960px;margin:0 auto;padding:3rem 2rem 5rem}
    .trip-map{margin-bottom:2.5rem}
    .trip-map img{max-width:100%;border-radius:4px;border:1px solid var(--border);display:block}
    .trip-intro{font-size:0.88rem;line-height:1.8;margin-bottom:2.5rem;padding:1.5rem 2rem;background:#fff;border:1px solid var(--border);border-radius:4px;white-space:pre-wrap}
    .sections-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:1.5rem}
    .sc-card{display:block;text-decoration:none;color:inherit;border:1px solid var(--border);background:#fff;transition:transform 0.2s,box-shadow 0.2s}
    .sc-card:hover{transform:translateY(-3px);box-shadow:0 8px 30px rgba(26,26,24,0.1)}
    .sc-card:hover .sc-link{color:var(--accent)}
    .sc-img{width:100%;height:200px;background:center/cover no-repeat var(--border)}
    .sc-ph{display:flex;align-items:center;justify-content:center;font-size:1.5rem;letter-spacing:0.1em;color:var(--muted)}
    .sc-body{padding:1.2rem 1.4rem 1.4rem}
    .sc-title{font-family:'Cormorant Garamond',serif;font-size:1.6rem;font-weight:300;margin-bottom:0.5rem}
    .sc-link{font-size:0.65rem;letter-spacing:0.14em;text-transform:uppercase;color:var(--muted);border-bottom:1px solid currentColor;padding-bottom:1px;transition:color 0.2s}
    .edit-fab{display:none;position:fixed;bottom:1.5rem;right:1.5rem;z-index:500;background:var(--accent);color:#fff;border:none;border-radius:50px;padding:0.65rem 1.1rem;font-family:'Jost',sans-serif;font-size:0.72rem;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,0.25);text-decoration:none}
    footer{text-align:center;padding:2rem;font-size:0.62rem;letter-spacing:0.1em;text-transform:uppercase;color:var(--muted);border-top:1px solid var(--border);margin-top:3rem}
    @media(max-width:640px){nav{padding:0.9rem 1.2rem}.trip-hero-text{padding:1.5rem}.trip-main{padding:2rem 1.2rem 4rem}.sections-grid{grid-template-columns:1fr;gap:1rem}.sc-img{height:160px}}
  </style>
</head>
<body>
  <nav>
    <a class="nav-brand" href="/">The Brodies</a>
    <ul class="nav-links">
      <li><a href="/">Trips</a></li>
      <li><a href="/cocktails/">Cocktails</a></li>
    </ul>
  </nav>
  <div class="trip-hero" ${trip.thumbnail ? `style="background-image:url('${escHtml(trip.thumbnail)}')"` : ''}>
    <div class="trip-hero-overlay"></div>
    <div class="trip-hero-text">
      <h1>${escHtml(trip.name)}${statusBadge}</h1>
      ${trip.meta ? `<p class="meta">${escHtml(trip.meta)}</p>` : ''}
      ${formatDateRange(trip.startDate, trip.endDate) ? `<p class="meta">${escHtml(formatDateRange(trip.startDate, trip.endDate))}</p>` : ''}
    </div>
  </div>
  <main class="trip-main">
    ${trip.notes ? `<div class="trip-intro">${escHtml(trip.notes).replace(/\n/g,'<br>')}</div>` : ''}
    ${mapHtml}
    <div class="sections-grid">${sectionCards}</div>
  </main>
  <a class="edit-fab" id="edit-fab" href="/admin?edit=${escHtml(slug)}">Edit Trip</a>
  <footer>&copy; The Brodies</footer>
  <script>document.getElementById('edit-fab').style.display='block';</script>
</body>
</html>`;
}

function renderSectionPage(trip, tripSlug, sectionSlug) {
  const sectionsArr = Array.isArray(trip.sections) ? trip.sections : (trip.sections ? [trip.sections] : []);
  const section = sectionsArr.filter(Boolean).find(s => toSlug(s.title) === sectionSlug);
  if (!section) return `<html><body style="padding:2rem;font-family:sans-serif"><h2>Section not found</h2><p><a href="/trips/${escHtml(tripSlug)}">← Back to ${escHtml(trip.name)}</a></p></body></html>`;

  // Normalize subsections — backward compat with old section.photos format
  let subsections = (section.subsections || []).filter(Boolean);
  if (!subsections.length) {
    const photos = Array.isArray(section.photos) ? section.photos : (section.photos ? [section.photos] : []);
    subsections = [{ title: '', notes: '', photos }];
  }

  function renderPhoto(photo) {
    /* v2 */ const src = photo.src || (photo.key ? '/' + photo.key : '');
    const isVideo = /\.(mp4|mov|webm|m4v)$/i.test(src);
    const cap = photo.caption ? `<figcaption>${escHtml(photo.caption)}</figcaption>` : '';
    if (isVideo) return `<figure class="photo-item" onclick="openVideo('${escHtml(src)}')" style="cursor:pointer"><video src="${escHtml(src)}" muted loop playsinline preload="metadata" style="width:100%;height:200px;object-fit:cover;display:block" onmouseenter="this.play()" onmouseleave="this.pause()"></video>${cap}</figure>`;
    return `<figure class="photo-item" onclick="openLightbox('${escHtml(src)}')"><img src="${escHtml(src)}" alt="${escHtml(photo.caption||'')}" loading="lazy">${cap}</figure>`;
  }

  const subsectionsHtml = subsections.map(sub => {
    const photos = (sub.photos||[]).filter(Boolean).map(renderPhoto).join('');
    return `<div class="subsection">
      ${sub.title ? `<h3 class="subsection-title">${escHtml(sub.title)}</h3>` : ''}
      ${sub.notes ? `<div class="subsection-notes">${escHtml(sub.notes).replace(/\n/g,'<br>')}</div>` : ''}
      ${photos ? `<div class="photo-grid">${photos}</div>` : ''}
    </div>`;
  }).join('');

  // Hero background: explicit coverImage > first photo of first subsection > trip thumbnail
  let heroImg = section.coverImage || trip.thumbnail || '';
  if (!heroImg) {
    for (const sub of subsections) {
      if (sub.photos && sub.photos.length) { const p=sub.photos[0]; heroImg = p.src||(p.key?'/'+p.key:''); break; }
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(section.title)} — ${escHtml(trip.name)} — The Brodies</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap">
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    :root{--cream:#f9f7f3;--ink:#1a1a18;--muted:#7a7a72;--border:#e0ddd8;--accent:#8b3a2a;--gold:#c9a84c}
    body{font-family:'Jost',sans-serif;background:var(--cream);color:var(--ink);font-weight:300}
    nav{position:fixed;top:0;left:0;right:0;z-index:200;display:flex;justify-content:space-between;align-items:center;padding:1rem 2.5rem;background:rgba(249,247,243,0.95);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
    .nav-brand{font-family:'Cormorant Garamond',serif;font-size:1rem;font-weight:600;letter-spacing:0.2em;text-transform:uppercase;text-decoration:none;color:var(--ink)}
    .nav-links{display:flex;gap:2rem;list-style:none}
    .nav-links a{font-size:0.68rem;letter-spacing:0.14em;text-transform:uppercase;text-decoration:none;color:var(--muted);transition:color 0.2s}
    .nav-links a:hover{color:var(--ink)}
    .section-hero{position:relative;height:40vh;min-height:220px;background:var(--ink) center/cover no-repeat;margin-top:56px;display:flex;align-items:flex-end}
    .section-hero-overlay{position:absolute;inset:0;background:linear-gradient(to top,rgba(16,14,12,0.75) 0%,rgba(16,14,12,0.1) 50%,transparent 100%)}
    .section-hero-text{position:relative;z-index:2;padding:2.5rem 3rem}
    .back-link{display:inline-flex;align-items:center;gap:0.4rem;font-size:0.65rem;letter-spacing:0.14em;text-transform:uppercase;color:rgba(255,255,255,0.6);text-decoration:none;margin-bottom:0.7rem}
    .back-link:hover{color:#fff}
    .section-hero-text h1{font-family:'Cormorant Garamond',serif;font-size:clamp(2.5rem,6vw,4.5rem);font-weight:300;color:#fff;line-height:1;border-left:2px solid var(--accent);padding-left:1rem}
    .trip-label{margin-top:0.6rem;padding-left:1.1rem;font-size:0.65rem;letter-spacing:0.22em;text-transform:uppercase;color:rgba(255,255,255,0.55)}
    .section-main{max-width:1100px;margin:0 auto;padding:3rem 2rem 5rem}
    .section-intro{font-size:0.88rem;line-height:1.8;color:var(--ink);margin-bottom:2.5rem;white-space:pre-wrap}
    .subsection{margin-bottom:3.5rem}
    .subsection-title{font-family:'Cormorant Garamond',serif;font-size:1.4rem;font-weight:300;margin-bottom:0.8rem;padding-bottom:0.4rem;border-bottom:1px solid var(--border)}
    .subsection-notes{font-size:0.88rem;line-height:1.8;color:var(--ink);margin-bottom:1.2rem;white-space:pre-wrap}
    .photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:0.75rem}
    .photo-item{cursor:pointer;overflow:hidden;border-radius:2px}
    .photo-item img{width:100%;height:200px;object-fit:cover;display:block;transition:opacity 0.2s}
    .photo-item:hover img{opacity:0.88}
    .photo-item figcaption{font-size:0.68rem;letter-spacing:0.06em;color:var(--ink);padding:0.35rem 0.1rem}
    .lightbox{display:none;position:fixed;inset:0;background:rgba(0,0,0,0.92);z-index:1000;align-items:center;justify-content:center}
    .lightbox.active{display:flex}
    .lightbox img{max-width:90vw;max-height:90vh;object-fit:contain}
    .lb-close,.lb-prev,.lb-next{position:absolute;background:none;border:none;color:#fff;font-size:2rem;cursor:pointer;padding:1rem;opacity:0.7;transition:opacity 0.2s}
    .lb-close:hover,.lb-prev:hover,.lb-next:hover{opacity:1}
    .lb-close{top:1rem;right:1.5rem;font-size:2.5rem}
    .lb-prev{left:1rem;font-size:3rem}
    .lb-next{right:1rem;font-size:3rem}
    .edit-fab{display:none;position:fixed;bottom:1.5rem;right:1.5rem;z-index:500;background:var(--accent);color:#fff;border:none;border-radius:50px;padding:0.65rem 1.1rem;font-family:'Jost',sans-serif;font-size:0.72rem;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,0.25);text-decoration:none}
    footer{text-align:center;padding:2rem;font-size:0.62rem;letter-spacing:0.1em;text-transform:uppercase;color:var(--muted);border-top:1px solid var(--border);margin-top:3rem}
    @media(max-width:640px){nav{padding:0.9rem 1.2rem}.section-hero-text{padding:1.5rem}.section-main{padding:2rem 1.2rem 4rem}.photo-grid{grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:0.4rem}.photo-item img{height:140px}}
  </style>
</head>
<body>
  <nav>
    <a class="nav-brand" href="/">The Brodies</a>
    <ul class="nav-links">
      <li><a href="/">Trips</a></li>
      <li><a href="/cocktails/">Cocktails</a></li>
    </ul>
  </nav>
  <div class="section-hero" ${heroImg ? `style="background-image:url('${escHtml(heroImg)}')"` : ''}>
    <div class="section-hero-overlay"></div>
    <div class="section-hero-text">
      <a class="back-link" href="/trips/${escHtml(tripSlug)}">← ${escHtml(trip.name)}</a>
      <h1>${escHtml(section.title)}</h1>
      <p class="trip-label">${escHtml(trip.name)}</p>
    </div>
  </div>
  <main class="section-main">
    ${section.notes ? `<div class="section-intro">${escHtml(section.notes).replace(/\n/g,'<br>')}</div>` : ''}
    ${subsectionsHtml}
  </main>
  <a class="edit-fab" id="edit-fab" href="/admin?edit=${escHtml(tripSlug)}">Edit Trip</a>
  <style>.lightbox{flex-direction:column;gap:0.9rem}.lightbox img{max-height:80vh}#lb-video{max-height:78vh!important}.lb-cap{color:#f2efe9;font-family:'Jost',sans-serif;font-size:0.95rem;letter-spacing:0.03em;line-height:1.5;text-align:center;max-width:min(760px,86vw);padding:0 1rem}.lb-cap:empty{display:none}</style>
  <div id="lightbox" class="lightbox" onclick="closeLightbox()">
    <button class="lb-close" onclick="closeLightbox()">×</button>
    <button class="lb-prev" onclick="event.stopPropagation();moveLightbox(-1)">&#8249;</button>
    <img id="lb-img" src="" alt="">
    <div id="lb-cap" class="lb-cap" onclick="event.stopPropagation()"></div>
    <button class="lb-next" onclick="event.stopPropagation();moveLightbox(1)">&#8250;</button>
  </div>
  <footer>&copy; The Brodies</footer>
  <script>
    let lbImages=[],lbIdx=0;
    function openLightbox(src){
      const vl=document.getElementById('lb-video');
      if(vl){vl.pause();vl.style.display='none';}
      const img=document.getElementById('lb-img');
      img.style.display='';
      lbImages=Array.from(document.querySelectorAll('.photo-item img')).map(i=>i.getAttribute('src'));
      lbIdx=lbImages.indexOf(src);if(lbIdx<0)lbIdx=0;
      img.src=lbImages[lbIdx];
      document.getElementById('lightbox').classList.add('active');
      document.body.style.overflow='hidden';
    }
    function closeLightbox(){
      document.getElementById('lightbox').classList.remove('active');
      document.body.style.overflow='';
      const vl=document.getElementById('lb-video');
      if(vl){vl.pause();vl.remove();}
    }
    function openVideo(src){
      const lb=document.getElementById('lightbox');
      let vl=document.getElementById('lb-video');
      if(!vl){
        vl=document.createElement('video');vl.id='lb-video';vl.controls=true;vl.playsinline=true;
        vl.style.cssText='width:90vw;max-height:85vh;display:block;margin:auto;background:#000';
        vl.onclick=e=>e.stopPropagation();
        document.getElementById('lb-img').insertAdjacentElement('afterend',vl);
      }
      vl.src=src;document.getElementById('lb-img').style.display='none';
      vl.style.display='block';lb.classList.add('active');document.body.style.overflow='hidden';vl.play();
    }
    function moveLightbox(dir){lbIdx=(lbIdx+dir+lbImages.length)%lbImages.length;document.getElementById('lb-img').src=lbImages[lbIdx];}
    document.getElementById('edit-fab').style.display='block';
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape')closeLightbox();
      if(e.key==='ArrowLeft')moveLightbox(-1);
      if(e.key==='ArrowRight')moveLightbox(1);
    });
  </script>
  <script>
    (function(){
      function capFor(src){
        var figs=document.querySelectorAll('.photo-item');
        for(var i=0;i<figs.length;i++){var m=figs[i].querySelector('img,video');if(m&&m.getAttribute('src')===src){var c=figs[i].querySelector('figcaption');return c?c.textContent:'';}}
        return '';
      }
      function setCap(src){var el=document.getElementById('lb-cap');if(el)el.textContent=capFor(src);}
      var oOpen=window.openLightbox,oMove=window.moveLightbox,oVid=window.openVideo;
      window.openLightbox=function(src){oOpen(src);setCap(document.getElementById('lb-img').getAttribute('src'));};
      window.moveLightbox=function(d){
        if(!document.getElementById('lightbox').classList.contains('active'))return;
        var v=document.getElementById('lb-video');
        if(v){v.pause();v.remove();document.getElementById('lb-img').style.display='';}
        if(!lbImages.length){lbImages=Array.from(document.querySelectorAll('.photo-item img')).map(function(i){return i.getAttribute('src');});lbIdx=d>0?-1:0;if(!lbImages.length){closeLightbox();return;}}
        oMove(d);setCap(document.getElementById('lb-img').getAttribute('src'));
      };
      window.openVideo=function(src){oVid(src);setCap(src);};
    })();
  </script>
</body>
</html>`;
}

function formatDateRange(startDate, endDate) {
  if (!startDate) return '';
  const fmt = (d, opts) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', opts);
  const s = new Date(startDate + 'T12:00:00');
  if (!endDate || startDate === endDate) return fmt(startDate, { month: 'short', day: 'numeric', year: 'numeric' });
  const e = new Date(endDate + 'T12:00:00');
  if (s.getFullYear() === e.getFullYear()) {
    if (s.getMonth() === e.getMonth())
      return `${fmt(startDate, { month: 'short', day: 'numeric' })}–${e.getDate()}, ${s.getFullYear()}`;
    return `${fmt(startDate, { month: 'short', day: 'numeric' })} – ${fmt(endDate, { month: 'short', day: 'numeric' })}, ${s.getFullYear()}`;
  }
  return `${fmt(startDate, { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmt(endDate, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
