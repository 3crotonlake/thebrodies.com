// One-time move of the OLD thebrodies.com content (kept in the "thebrodies-content" KV store) into this site.
// Admin only. Nothing in the old store is changed, so it can be run again safely.
//
//   GET  /api/import-old                      -> what there is to import, and what is already here
//   POST /api/import-old/trip?slug=…[&force=1] -> import one trip (force = replace an earlier import of it)
//   POST /api/import-old/cocktails             -> import the cocktails as pages in a "Cocktails" section
//
// Old trip:  { name, year, country, city, startDate, endDate, status, notes, thumbnail,
//              sections: [ { title, notes, coverImage, subsections: [ { title, notes, photos: [ { src, caption } ] } ] } ] }
// New trip:  each old section becomes a place (with a pin found by looking its name up on OpenStreetMap),
//            each subsection becomes a titled part of that place's photo arrangement.
import { HttpError, json, str, uuid, sleep } from './util.js';
import { loadSite, saveMeta, loadTrip, loadTrips, saveTrip, loadEntries, saveEntry, loadMeta } from './db.js';
import { validKey, newKey, imageSize } from './storage.js';
import { cleanLayout } from './layout.js';
import { cleanDestinations, normCountry, destSearch, learnCenters, destFrom, centerKey } from './geo.js';

const tripId = (slug) => 'old-' + String(slug).replace(/[^\w-]/g, '_').slice(0, 60);
const isVideo = (k) => /\.(mp4|mov|webm|m4v)$/i.test(k);
const stripHtml = (s) => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p[^>]*>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();

export async function importOld(request, env, url, what) {
  if (!env.OLDKV) throw new HttpError(500, 'The old site’s store isn’t connected (add the OLDKV binding in wrangler.toml).');
  const kv = env.OLDKV;
  if (request.method === 'GET' && !what) {
    const slugs = (await kv.get('trips:index', { type: 'json' })) || [];
    const trips = [];
    for (const slug of slugs) {
      const t = await kv.get('trip:' + slug, { type: 'json' });
      trips.push({ slug, name: (t && t.name) || slug, done: !!(await loadTrip(env, tripId(slug))) });
    }
    const cocktails = ((await kv.get('cocktails:index', { type: 'json' })) || []).length;
    return json({ trips, cocktails });
  }
  if (request.method === 'POST' && what === 'trip') return json(await importTrip(env, kv, str(url.searchParams.get('slug'), 120), url.searchParams.get('force') === '1'));
  if (request.method === 'POST' && what === 'cocktails') return json(await importCocktails(env, kv));
  if (request.method === 'GET' && what === 'pinless') return json(await pinless(env));
  if (request.method === 'GET' && what === 'trip-ids') return json((await loadTrips(env)).map((t) => ({ id: t.id, title: t.title })));
  if (request.method === 'POST' && what === 'rebuild-dests') return json(await rebuildDests(env, str(url.searchParams.get('id'), 80)));
  if (request.method === 'POST' && what === 'set-pins') return json(await setPins(env, await request.json().catch(() => ({}))));
  if (request.method === 'POST' && what === 'fix-pins') return json(await fixPins(env, str(url.searchParams.get('id'), 80)));
  throw new HttpError(404, 'Not found.');
}

// An old photo address -> a key in R2. "/images/…" is already there; a full web address (old Cloudinary photos) is copied in.
async function keyFor(env, src, slug) {
  if (!src) return null;
  if (src.startsWith('/images/')) { const k = decodeURIComponent(src.slice(1).split('?')[0]); return validKey(k) ? k : null; }
  if (/^https?:\/\//.test(src)) {
    try {
      const u = new URL(src);
      if (u.hostname.endsWith('thebrodies.com') && u.pathname.startsWith('/images/')) return keyFor(env, u.pathname, slug);
      const r = await fetch(src);
      if (!r.ok) return null;
      const key = newKey('imported/' + slug, decodeURIComponent(u.pathname.split('/').pop() || 'photo.jpg'));
      await env.IMAGES.put(key, await r.arrayBuffer(), { httpMetadata: { contentType: (r.headers.get('Content-Type') || 'image/jpeg').split(';')[0] } });
      return key;
    } catch { return null; }
  }
  return null;
}

async function findPlace(name, country) {
  const tries = [country && country !== 'Multiple' ? `${name}, ${country}` : '', name].filter(Boolean);
  for (const q of tries) {
    try {
      const hits = await destSearch(q);
      await sleep(1100); // OpenStreetMap asks for at most one search a second
      if (hits.length) return hits[0];
    } catch { await sleep(1100); }
  }
  return null;
}

async function importTrip(env, kv, slug, force) {
  const old = await kv.get('trip:' + slug, { type: 'json' });
  if (!old) throw new HttpError(404, 'No old trip called ' + slug);
  const id = tripId(slug);
  const existing = await loadTrip(env, id);
  if (existing && !force) return { slug, skipped: true, title: existing.title };

  const trip = {
    id, title: str(old.name, 160) || slug,
    startDate: str(old.startDate, 10), endDate: str(old.endDate, 10),
    destinations: [], group: 'brodie',
    summary: stripHtml(old.notes).slice(0, 5000),
    coverPhotoId: null, places: [], parts: [], extras: [], photos: [],
    ...(old.status === 'planning' ? { planning: true } : {}),
    importedFrom: slug,
  };
  if (!trip.startDate && old.year) trip.startDate = `${old.year}-01-01`;
  const country = normCountry(old.country);
  const photoByKey = new Map();
  const addPhoto = async (src, caption, placeId) => {
    const key = await keyFor(env, src, slug);
    if (!key) return null;
    if (photoByKey.has(key)) return photoByKey.get(key);
    const video = isVideo(key);
    const size = video ? null : await imageSize(env, key);
    const photo = { id: uuid(), publicId: key, width: (size && size.width) || 0, height: (size && size.height) || 0, caption: str(caption, 500), placeId: placeId || null, extraId: null, ...(video ? { video: true } : {}) };
    trip.photos.push(photo);
    photoByKey.set(key, photo);
    return photo;
  };

  const notes = [];
  const sections = (Array.isArray(old.sections) ? old.sections : old.sections ? [old.sections] : []).filter(Boolean);
  const dests = [];
  for (const sec of sections) {
    const name = str(sec.title, 160) || 'Photos';
    const hit = await findPlace(name, country);
    const place = {
      id: uuid(), name, lat: hit ? hit.lat : 0, lng: hit ? hit.lng : 0, date: '', endDate: '', partId: null,
      notes: str(sec.notes, 50000), country: hit ? hit.country : country, state: hit && hit.state ? hit.state : '',
      coverPhotoId: null, layout: null,
    };
    if (!hit) notes.push(`No map pin found for “${name}” — set it in Edit place.`);
    else dests.push(hit);
    // subsections -> the photo arrangement (old trips before subsections kept photos on the section)
    let subs = Array.isArray(sec.subsections) && sec.subsections.length ? sec.subsections : [{ title: '', notes: '', photos: Array.isArray(sec.photos) ? sec.photos : sec.photos ? [sec.photos] : [] }];
    const layoutSections = [];
    for (const sub of subs.filter(Boolean)) {
      const items = [];
      for (const ph of (Array.isArray(sub.photos) ? sub.photos : []).filter(Boolean)) {
        const photo = await addPhoto(ph.src || (ph.key ? '/' + ph.key : ''), ph.caption, place.id);
        if (photo) items.push({ photoId: photo.id, w: 1, h: 1 });
      }
      layoutSections.push({ title: str(sub.title, 120), text: str(sub.notes, 5000), level: 1, items });
    }
    place.layout = cleanLayout(new Set(trip.photos.filter((p) => p.placeId === place.id).map((p) => p.id)), layoutSections);
    if (sec.coverImage) {
      const c = await addPhoto(sec.coverImage, '', place.id);
      if (c) place.coverPhotoId = c.id;
    }
    trip.places.push(place);
  }
  if (old.thumbnail) {
    const c = await addPhoto(old.thumbnail, '', null);
    if (c) trip.coverPhotoId = c.id;
  }
  if (!trip.coverPhotoId && trip.photos[0]) trip.coverPhotoId = trip.photos.find((p) => !p.video)?.id || trip.photos[0].id;

  // where the trip went (for the home map and the country count): the places found, else the old country/city
  trip.destinations = cleanDestinations(dests.length ? dests : country && country !== 'Multiple' ? [{ country, city: str(old.city, 80).split(',')[0] }] : []);
  const centers = await loadMeta(env, 'geoCenters', {});
  if (learnCenters(centers, dests)) await saveMeta(env, 'geoCenters', centers);

  await saveTrip(env, trip, old.startDate ? -Number(String(old.startDate).replace(/-/g, '')) : Date.now());
  return { slug, title: trip.title, places: trip.places.length, photos: trip.photos.length, notes };
}

async function importCocktails(env, kv) {
  const slugs = (await kv.get('cocktails:index', { type: 'json' })) || [];
  const site = await loadSite(env);
  let area = site.areas.find((a) => a.id === 'cocktails');
  if (!area) {
    area = { id: 'cocktails', title: 'Cocktails', type: 'pages', itemLabel: 'Cocktail' };
    site.areas.push(area);
    await saveMeta(env, 'site', site);
  }
  const have = new Set((await loadEntries(env)).filter((e) => e.area === area.id).map((e) => e.id));
  let added = 0;
  for (const [i, s] of slugs.entries()) {
    const c = await kv.get('cocktail:' + s, { type: 'json' });
    const id = 'cocktail-' + String(s).replace(/[^\w-]/g, '_').slice(0, 60);
    if (!c || have.has(id)) continue;
    const ingredients = (Array.isArray(c.ingredients) ? c.ingredients : []).map((x) => '• ' + str(x, 200)).join('\n');
    const entry = {
      id, area: area.id, title: str(c.name, 160) || s, summary: str(c.preview, 600), year: null,
      notes: [ingredients && '**Ingredients**\n' + ingredients, c.method && '**Method**\n' + str(c.method, 5000)].filter(Boolean).join('\n\n'),
      coverPhotoId: null, photos: [], layout: null,
    };
    if (c.photo) {
      const key = await keyFor(env, c.photo, 'cocktails');
      if (key) {
        const size = await imageSize(env, key);
        const photo = { id: uuid(), publicId: key, width: (size && size.width) || 0, height: (size && size.height) || 0, caption: '' };
        entry.photos.push(photo);
        entry.coverPhotoId = photo.id;
      }
    }
    await saveEntry(env, entry, i + 1);
    added++;
  }
  return { added, total: slugs.length };
}

// ---------- places that came across without a map pin ----------
const noPin = (pl) => !pl.lat && !pl.lng;

async function pinless(env) {
  return (await loadTrips(env)).filter((t) => t.places.some(noPin)).map((t) => ({ id: t.id, title: t.title, missing: t.places.filter(noPin).length }));
}

// Candidate searches for a descriptive name like "Day 1 — Bangkok" or "Bryce Canyon & Mystic Hot Springs":
// the whole name, then each piece split at — – - & , / + and "and", without words like "Day 3".
function namePieces(name) {
  const clean = (t) => t.replace(/\bday\s*\d+\b/ig, '').replace(/[“”"'’!?.…()]/g, ' ').replace(/\s+/g, ' ').trim();
  const out = [clean(name)];
  for (const part of name.split(/\s[—–-]\s|—|–|&|,|\/|\+|\band\b/i)) { const c = clean(part); if (c.length > 2) out.push(c); }
  return [...new Set(out)].filter(Boolean).slice(0, 5);
}

async function fixPins(env, id) {
  const trip = await loadTrip(env, id);
  if (!trip) throw new HttpError(404, 'Trip not found.');
  const countries = [...new Set([...trip.places.filter((p) => !noPin(p)).map((p) => p.country), ...(trip.destinations || []).map((d) => d.country)].filter((c) => c && c !== 'Multiple'))];
  const fixed = [], guessed = [];
  for (const [i, pl] of trip.places.entries()) {
    if (!noPin(pl)) continue;
    let hit = null, broad = null; // a city or town beats a whole country ("Switzerland — Lausanne" -> Lausanne)
    for (const piece of namePieces(pl.name)) {
      for (const q of [...countries.map((c) => `${piece}, ${c}`), piece]) {
        try {
          const r = await destSearch(q); await sleep(1100);
          const ok = r.find((h) => !countries.length || countries.includes(h.country));
          if (ok && ok.level !== 'country') { hit = ok; break; }
          if (ok && !broad) broad = ok;
        } catch { await sleep(1100); }
      }
      if (hit) break;
    }
    hit = hit || broad;
    if (hit) { Object.assign(pl, { lat: hit.lat, lng: hit.lng, country: hit.country, state: hit.state || '' }); fixed.push(pl.name); continue; }
    // last resort: next to the nearest place in the trip that has a pin (the one before it, else after it)
    const near = [...trip.places.slice(0, i).reverse(), ...trip.places.slice(i + 1)].find((p) => !noPin(p));
    if (near) { Object.assign(pl, { lat: near.lat + 0.02, lng: near.lng + 0.02, country: near.country, state: near.state || '' }); guessed.push(pl.name); }
  }
  await saveTrip(env, trip);
  return { title: trip.title, fixed, guessed, still: trip.places.filter(noPin).map((p) => p.name) };
}

// Set pins from a list: [{ tripId, placeId, q }] — each place's pin moves to the first search result for q ("Córdoba, Spain").
async function setPins(env, body) {
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 25);
  const byTrip = new Map();
  const out = [];
  for (const it of items) {
    const q = str(it && it.q, 200), tid = str(it && it.tripId, 80), pid = str(it && it.placeId, 80);
    if (!q || !tid || !pid) continue;
    if (!byTrip.has(tid)) byTrip.set(tid, await loadTrip(env, tid));
    const trip = byTrip.get(tid);
    const place = trip && trip.places.find((p) => p.id === pid);
    if (!place) { out.push({ q, ok: false, why: 'place not found' }); continue; }
    let hit = null;
    try { hit = (await destSearch(q))[0] || null; } catch {}
    await sleep(1100);
    if (!hit) { out.push({ name: place.name, q, ok: false, why: 'no match' }); continue; }
    Object.assign(place, { lat: hit.lat, lng: hit.lng, country: hit.country, state: hit.state || '' });
    out.push({ name: place.name, q, ok: true, where: [hit.city, hit.state, hit.country].filter(Boolean).join(', ') });
  }
  for (const trip of byTrip.values()) if (trip) await saveTrip(env, trip);
  return { results: out };
}

// "Where the trip went" (the big map on Our Travels) rebuilt from the trip's own stops: each pinned stop is looked up
// (which city / state / country is this spot?), and that place's pin on the big map goes where the stop's pin is.
async function rebuildDests(env, id) {
  const trip = await loadTrip(env, id);
  if (!trip) throw new HttpError(404, 'Trip not found.');
  const found = [], spots = {};
  for (const pl of trip.places) {
    if (!pl.lat && !pl.lng) continue;
    let d = null;
    try { d = await destFrom(pl.lat, pl.lng); } catch {}
    await sleep(1100);
    if (!d) d = pl.country ? { country: pl.country, ...(pl.state ? { state: pl.state } : {}) } : null;
    if (!d) continue;
    const clean = cleanDestinations([d])[0];
    if (!clean) continue;
    found.push(clean);
    spots[centerKey(clean)] = spots[centerKey(clean)] || { lat: pl.lat, lng: pl.lng };
  }
  if (!found.length) return { title: trip.title, destinations: trip.destinations || [], unchanged: true };
  trip.destinations = cleanDestinations(found);
  await saveTrip(env, trip);
  const centers = await loadMeta(env, 'geoCenters', {});
  for (const d of trip.destinations) { const k = centerKey(d); if (spots[k]) centers[k] = spots[k]; }
  await saveMeta(env, 'geoCenters', centers);
  return { title: trip.title, destinations: trip.destinations };
}
