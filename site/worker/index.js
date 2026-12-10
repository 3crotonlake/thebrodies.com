// The whole API. Cloudflare runs this for every request to /api/... (see functions/api/[[route]].js).
import { HttpError, json, readJson, str, sleep, uuid, cropVal, rotVal } from './util.js';
import { DEFAULT_SITE, ensureSchema, loadMeta, saveMeta, loadSite, loadTrips, loadTrip, saveTrip, deleteTrip, loadEntries } from './db.js';
import { putAreas, putAreaCover, createEntry, updateEntry, removeEntry, entryExtra, reorderEntries, addEntryPhoto, updateEntryPhoto, removeEntryPhoto } from './entries.js';
import { authModes, isAdmin, passwordOk, sessionCookie, clearCookie, canView, sitePasswordOk, viewCookie, gateOn } from './auth.js';
import { photosReady, validKey, destroyPhoto, uploadSmall, uploadMultipart, googlePhotosFetch } from './storage.js';
import { importOld } from './import-old.js';
import { getWatchlist, watchlistAdmin } from './watchlist.js';
import { cleanLayout, dropFromLayout } from './layout.js';
import { cleanDestinations, centerKey, fetchCenter, learnCenters, lookupCountry, placeSearch, destSearch, destFrom } from './geo.js';

export async function handle(request, env, ctx) {
  try {
    return await route(request, env, ctx);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error(err);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
}

const tripNotFound = () => new HttpError(404, 'Trip not found.');
const placeNotFound = () => new HttpError(404, 'Place not found.');

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const method = request.method;
  const seg = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '').split('/').filter(Boolean);
  await ensureSchema(env);
  // SAFETY: the local test copy must never delete real photos (storage.js also keeps deleting off until DELETE_FILES=1).
  const canDeletePhotos = !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

  // writes must come from our own pages
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin && new URL(origin).host !== url.host) throw new HttpError(403, 'Cross-site request blocked.');
  }

  // ---- open to everyone ----
  if (method === 'GET' && seg[0] === 'data' && !seg[1]) return getData(request, env);
  if (method === 'GET' && seg[0] === 'watchlist' && !seg[1]) return getWatchlist(request, env, ctx);
  if (method === 'POST' && seg[0] === 'login' && !seg[1]) return login(request, env, url);
  if (method === 'POST' && seg[0] === 'unlock' && !seg[1]) return unlock(request, env, url);
  if (method === 'POST' && seg[0] === 'logout' && !seg[1]) return json({ ok: true }, 200, { 'Set-Cookie': clearCookie(url.protocol === 'https:') });

  // ---- everything below needs an admin ----
  if (!(await isAdmin(request, env))) throw new HttpError(401, 'Please log in to edit.');

  if (method === 'GET' && seg[0] === 'geocode') {
    const q = str(url.searchParams.get('q'), 200);
    if (!q) return json([]);
    try { return json(await placeSearch(q)); } catch { throw new HttpError(502, 'Place search is unavailable right now. You can still click the map to drop a pin.'); }
  }
  if (method === 'GET' && seg[0] === 'destsearch') {
    const q = str(url.searchParams.get('q'), 120);
    if (!q) return json([]);
    try { return json(await destSearch(q)); } catch { throw new HttpError(502, 'Search is unavailable right now. Please try again in a moment.'); }
  }
  if (method === 'GET' && seg[0] === 'destfrom') {
    const lat = Number(url.searchParams.get('lat')), lng = Number(url.searchParams.get('lng'));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpError(400, 'Bad position.');
    try { return json(await destFrom(lat, lng)); } catch { throw new HttpError(502, 'Couldn’t look that up right now. Please try again.'); }
  }
  if (method === 'POST' && seg[0] === 'upload' && !seg[1]) return uploadSmall(request, env, url);
  if (seg[0] === 'upload-mp' && seg[1] && !seg[2]) return uploadMultipart(request, env, url, seg[1]);
  if (method === 'POST' && seg[0] === 'gp-fetch' && !seg[1]) return googlePhotosFetch(request, env);
  if (seg[0] === 'import-old') return importOld(request, env, url, seg[1]);
  if (seg[0] === 'watchlist') return watchlistAdmin(request, env, url, seg);

  const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(request);

  if (method === 'PUT' && seg[0] === 'site' && !seg[1]) return putSite(env, body);
  if (method === 'PUT' && seg[0] === 'groups' && !seg[1]) return putGroups(env, body);
  if (method === 'PUT' && seg[0] === 'people' && !seg[1]) return putPeople(env, body);

  if (seg[0] === 'areas') {
    if (method === 'PUT' && !seg[1]) return putAreas(env, ctx, body, canDeletePhotos);
    if (method === 'PUT' && seg[1] && seg[2] === 'order') return reorderEntries(env, seg[1], body);
    if (method === 'PUT' && seg[1] && seg[2] === 'cover') return putAreaCover(env, seg[1], body);
  }
  if (seg[0] === 'entries') {
    if (method === 'POST' && !seg[1]) return createEntry(env, body);
    const eid = seg[1];
    if (eid && !seg[2]) {
      if (method === 'PUT') return updateEntry(env, eid, body);
      if (method === 'DELETE') return removeEntry(env, ctx, eid, canDeletePhotos);
    }
    if (eid && method === 'PUT' && ['notes', 'layout'].includes(seg[2]) && !seg[3]) return entryExtra(env, eid, seg[2], body);
    if (eid && seg[2] === 'photos') {
      if (method === 'POST' && !seg[3]) return addEntryPhoto(env, eid, body);
      if (seg[3] && method === 'PUT') return updateEntryPhoto(env, eid, seg[3], body);
      if (seg[3] && method === 'DELETE') return removeEntryPhoto(env, ctx, eid, seg[3], canDeletePhotos);
    }
  }
  if (seg[0] === 'trips') {
    if (method === 'POST' && !seg[1]) return createTrip(env, ctx, body);
    const id = seg[1];
    if (id && !seg[2]) {
      if (method === 'PUT') return updateTrip(env, ctx, id, body);
      if (method === 'DELETE') return removeTrip(env, ctx, id, canDeletePhotos);
    }
    if (id && seg[2] === 'places') {
      if (method === 'POST' && !seg[3]) return createPlace(env, id, body);
      const pid = seg[3];
      if (pid && !seg[4]) {
        if (method === 'PUT') return updatePlace(env, id, pid, body);
        if (method === 'DELETE') return removePlace(env, id, pid);
      }
      if (pid && method === 'PUT' && ['cover', 'notes', 'crop', 'layout'].includes(seg[4])) return placeExtra(env, id, pid, seg[4], body);
    }
    if (id && seg[2] === 'move-section' && method === 'PUT') return moveSection(env, id, body);
    if (id && seg[2] === 'sort-photos' && method === 'PUT') return sortPhotos(env, id, body);
    if (id && seg[2] === 'place-order' && method === 'PUT') return placeOrder(env, id, body);
    if (id && seg[2] === 'parts') {
      if (method === 'POST' && !seg[3]) return createPart(env, id, body);
      const part = seg[3];
      if (part && !seg[4] && method === 'PUT') return updatePart(env, id, part, body);
      if (part && !seg[4] && method === 'DELETE') return removePart(env, id, part);
    }
    if (id && seg[2] === 'extras') {
      if (method === 'POST' && !seg[3]) return createExtra(env, id, body);
      const eid = seg[3];
      if (eid && !seg[4]) {
        if (method === 'PUT') return updateExtra(env, id, eid, body);
        if (method === 'DELETE') return removeExtra(env, id, eid);
      }
      if (eid && method === 'PUT' && ['notes', 'layout'].includes(seg[4]) && !seg[5]) return extraExtra(env, id, eid, seg[4], body);
    }
    if (id && seg[2] === 'photos') {
      if (method === 'POST' && !seg[3]) return addPhoto(env, id, body);
      const phid = seg[3];
      if (phid && method === 'PUT') return updatePhoto(env, id, phid, body);
      if (phid && method === 'DELETE') return removePhoto(env, ctx, id, phid, canDeletePhotos);
    }
  }
  throw new HttpError(404, 'Not found.');
}

// ---------- reading ----------
async function getData(request, env) {
  // With a site password set, strangers get nothing but the site's name and the way to sign in.
  if (!(await canView(request, env))) {
    const { title } = await loadSite(env);
    return json({ locked: true, site: { title }, auth: authModes(env), loginEnabled: true }, 401);
  }
  const [site, trips, entries, geoCenters, admin] = await Promise.all([loadSite(env), loadTrips(env), loadEntries(env), loadMeta(env, 'geoCenters', {}), isAdmin(request, env)]);
  // once: each trip's old group (Brodie Family, Evan & Caroline, …) becomes the people who went
  if (!site.peopleMigrated) {
    const fam = ['evan', 'caroline', 'charlotte', 'sophia', 'hunter'];
    const map = { brodie: fam, 'evan-caroline': ['evan', 'caroline'], friends: ['evan', 'caroline'], evan: ['evan'], caroline: ['caroline'] };
    for (const t of trips) if (!Array.isArray(t.people)) { t.people = map[t.group] || []; await saveTrip(env, t); }
    site.peopleMigrated = true;
    await saveMeta(env, 'site', site);
  }
  // once: the first list had "Friends"; swap it for the real names (keeps any names already added)
  if (!site.peopleV2) {
    const have = new Set(site.people.map((p) => p.id));
    site.people = site.people.filter((p) => p.id !== 'friends');
    for (const p of DEFAULT_SITE.people) if (!have.has(p.id)) site.people.push({ ...p });
    for (const t of trips) if ((t.people || []).includes('friends')) { t.people = t.people.filter((id) => id !== 'friends'); await saveTrip(env, t); }
    site.peopleV2 = true;
    await saveMeta(env, 'site', site);
  }
  // the Movies & Shows card appears by itself once the Google Sheet address is set (it can be renamed or moved like any section)
  if (env.WATCHLIST_CSV && !site.areas.some((a) => a.type === 'watchlist') && !site.watchlistAdded) {
    site.areas.push({ id: 'movies', title: 'Movies & Shows', type: 'watchlist', itemLabel: 'Title' });
    site.watchlistAdded = true;
    await saveMeta(env, 'site', site);
  }
  return json({
    site, trips, entries, groups: site.groups, people: site.people, geoCenters, admin,
    loginEnabled: true, auth: authModes(env),
    photosReady: photosReady(env), resize: env.RESIZE === '1', gpClientId: env.GOOGLE_PHOTOS_CLIENT_ID || '',
  });
}

async function unlock(request, env, url) {
  const { password } = await readJson(request);
  if (!gateOn(env)) throw new HttpError(400, 'This site doesn’t have a password.');
  if (!(await sitePasswordOk(env, password))) {
    await sleep(800); // slows down guessing
    throw new HttpError(401, 'That isn’t the password.');
  }
  return json({ ok: true }, 200, { 'Set-Cookie': await viewCookie(env, url.protocol === 'https:') });
}

async function login(request, env, url) {
  const { password } = await readJson(request);
  if (!authModes(env).password) throw new HttpError(400, 'Password login isn’t turned on for this site.');
  if (!(await passwordOk(env, password))) {
    await sleep(800); // slows down guessing
    throw new HttpError(401, 'Wrong password.');
  }
  return json({ ok: true }, 200, { 'Set-Cookie': await sessionCookie(env, url.protocol === 'https:') });
}

// ---------- site settings and the map key ----------
async function putSite(env, body) {
  const site = await loadSite(env);
  site.title = str(body.title, 120) || site.title;
  site.tagline = str(body.tagline, 300);
  await saveMeta(env, 'site', site);
  return json(site);
}

async function putGroups(env, body) {
  const list = Array.isArray(body.groups) ? body.groups.slice(0, 20) : null;
  if (!list) throw new HttpError(400, 'Invalid key.');
  const site = await loadSite(env);
  const known = new Set(site.groups.map((g) => g.id));
  const seen = new Set();
  const next = [];
  for (const g of list) {
    const name = str(g && g.name, 40);
    const color = g && /^#[0-9a-f]{6}$/i.test(g.color) ? g.color.toLowerCase() : null;
    if (!name || !color) throw new HttpError(400, 'Every group needs a name and a color.');
    const id = known.has(g.id) && !seen.has(g.id) ? g.id : uuid().slice(0, 10); // new groups get a fresh id
    seen.add(id);
    next.push({ id, name, color });
  }
  site.groups = next;
  await saveMeta(env, 'site', site);
  for (const t of await loadTrips(env)) {
    if (t.group && !seen.has(t.group)) { t.group = ''; await saveTrip(env, t); } // removed group -> trips become "not assigned"
  }
  return json(next);
}

async function putPeople(env, body) {
  const list = Array.isArray(body.people) ? body.people.slice(0, 40) : null;
  if (!list) throw new HttpError(400, 'Invalid list.');
  const site = await loadSite(env);
  const known = new Set(site.people.map((p) => p.id));
  const seen = new Set(), next = [];
  for (const p of list) {
    const name = str(p && p.name, 40);
    if (!name) throw new HttpError(400, 'Every person needs a name.');
    const id = known.has(p.id) && !seen.has(p.id) ? p.id : uuid().slice(0, 10);
    seen.add(id);
    next.push({ id, name });
  }
  site.people = next;
  await saveMeta(env, 'site', site);
  for (const t of await loadTrips(env)) {
    if ((t.people || []).some((id) => !seen.has(id))) { t.people = t.people.filter((id) => seen.has(id)); await saveTrip(env, t); }
  }
  return json(next);
}

// ---------- map centres ----------
async function rememberCenters(env, list) {
  const centers = await loadMeta(env, 'geoCenters', {});
  if (learnCenters(centers, list)) await saveMeta(env, 'geoCenters', centers);
}

// Look up the middle of any country / state / city that doesn't have one yet (in the background, politely).
function queueCenters(env, ctx, dests) {
  if (!ctx || !ctx.waitUntil || !dests || !dests.length) return;
  ctx.waitUntil((async () => {
    const have = await loadMeta(env, 'geoCenters', {});
    for (const d of dests) {
      if (have[centerKey(d)]) continue;
      const c = await fetchCenter(d);
      if (c) {
        const fresh = await loadMeta(env, 'geoCenters', {});
        fresh[centerKey(d)] = c;
        await saveMeta(env, 'geoCenters', fresh);
      }
      await sleep(1100); // OpenStreetMap asks for at most one request a second
    }
  })());
}

// ---------- trips ----------
const groupId = (site, v) => (site.groups.some((g) => g.id === v) ? v : '');
const peopleIds = (site, v) => (Array.isArray(v) ? [...new Set(v)].filter((id) => site.people.some((p) => p.id === id)) : []);

async function createTrip(env, ctx, body) {
  const title = str(body.title, 160);
  if (!title) throw new HttpError(400, 'A trip needs a title.');
  const site = await loadSite(env);
  await rememberCenters(env, body.destinations);
  const trip = {
    id: uuid(),
    title,
    startDate: str(body.startDate, 10),
    endDate: str(body.endDate, 10),
    destinations: cleanDestinations(body.destinations),
    group: groupId(site, body.group),
    people: peopleIds(site, body.people),
    summary: str(body.summary),
    coverPhotoId: null,
    places: [],
    parts: [], // parts of a bigger trip you click into, e.g. one per country
    extras: [], // extra sections of the trip page, e.g. Food
    photos: [],
  };
  await saveTrip(env, trip);
  queueCenters(env, ctx, trip.destinations);
  return json(trip);
}

async function updateTrip(env, ctx, id, b) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  if (b.title !== undefined) trip.title = str(b.title, 160) || trip.title;
  if (b.startDate !== undefined) trip.startDate = str(b.startDate, 10);
  if (b.endDate !== undefined) trip.endDate = str(b.endDate, 10);
  if (b.destinations !== undefined) {
    await rememberCenters(env, b.destinations);
    trip.destinations = cleanDestinations(b.destinations);
    queueCenters(env, ctx, trip.destinations);
  }
  if (b.group !== undefined) trip.group = groupId(await loadSite(env), b.group);
  if (b.people !== undefined) trip.people = peopleIds(await loadSite(env), b.people);
  if (b.summary !== undefined) trip.summary = str(b.summary);
  if (b.coverPhotoId !== undefined) {
    const next = trip.photos.some((p) => p.id === b.coverPhotoId) ? b.coverPhotoId : null;
    if (next !== (trip.coverPhotoId || null)) { trip.cropTile = null; trip.cropBanner = null; } // a new photo starts centered
    trip.coverPhotoId = next;
  }
  if (b.cropTile !== undefined) trip.cropTile = cropVal(b.cropTile);
  if (b.cropBanner !== undefined) trip.cropBanner = cropVal(b.cropBanner);
  await saveTrip(env, trip);
  return json(trip);
}

// what a trip still holds, in words ('' when it is empty): a trip can only be deleted once everything in it is gone
function tripContents(trip) {
  const n = (list, one, many) => (list && list.length ? `${list.length} ${list.length === 1 ? one : many}` : '');
  return [n(trip.parts, 'part', 'parts'), n(trip.places, 'place', 'places'), n(trip.extras, 'section', 'sections'), n(trip.photos, 'photo', 'photos')].filter(Boolean).join(', ');
}

async function removeTrip(env, ctx, id, canDeletePhotos) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const left = tripContents(trip);
  if (left) throw new HttpError(400, `“${trip.title}” still has ${left} in it. Delete those first, then delete the trip.`);
  await deleteTrip(env, id);
  if (canDeletePhotos && ctx && ctx.waitUntil) ctx.waitUntil((async () => { for (const p of trip.photos) await destroyPhoto(env, p.publicId); })());
  return json({ ok: true });
}

// ---------- places ----------
// A place usually has a pin on the map; one with onMap false (e.g. "More Photos") is a tile only and needs no spot.
function placeFields(b) {
  const onMap = b.onMap !== false && b.onMap !== 'false';
  let lat = Number(b.lat), lng = Number(b.lng);
  const ok = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  if (!ok) { if (onMap) return null; lat = 0; lng = 0; }
  return { name: str(b.name, 160), lat, lng, onMap, date: str(b.date, 10), endDate: str(b.endDate, 10) };
}
const noCountry = { country: '', state: '' };

async function createPlace(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const f = placeFields(body);
  if (!f || !f.name) throw new HttpError(400, 'A place needs a name and a spot on the map.');
  const place = { id: uuid(), ...f, partId: partOf(trip, body.partId), notes: '', ...(f.onMap ? await lookupCountry(f.lat, f.lng) : noCountry) };
  trip.places.push(place);
  await saveTrip(env, trip);
  return json(place);
}

async function updatePlace(env, id, pid, body) {
  const trip = await loadTrip(env, id);
  const place = trip && trip.places.find((p) => p.id === pid);
  if (!place) throw placeNotFound();
  const f = placeFields(body);
  if (!f || !f.name) throw new HttpError(400, 'A place needs a name and a spot on the map.');
  const moved = f.lat !== place.lat || f.lng !== place.lng;
  Object.assign(place, f);
  if (body.partId !== undefined) place.partId = partOf(trip, body.partId);
  if (!f.onMap) Object.assign(place, noCountry);
  else if (moved || !place.country) Object.assign(place, await lookupCountry(f.lat, f.lng));
  await saveTrip(env, trip);
  return json(place);
}

// Dragging place tiles into a new order: the browser sends the ids in their new order (all of a trip's places,
// or just the ones shown on one page); those places swap into each other's slots and the rest stay put.
async function placeOrder(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x) => trip.places.some((p) => p.id === x));
  const slots = trip.places.map((p, i) => (ids.includes(p.id) ? i : -1)).filter((i) => i >= 0);
  const byId = Object.fromEntries(trip.places.map((p) => [p.id, p]));
  ids.forEach((pid, k) => { trip.places[slots[k]] = byId[pid]; });
  trip.manualOrder = true; // from now on the page keeps this order instead of sorting by date
  await saveTrip(env, trip);
  return json({ ok: true });
}

async function removePlace(env, id, pid) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  trip.places = trip.places.filter((p) => p.id !== pid);
  trip.photos.forEach((ph) => { if (ph.placeId === pid) ph.placeId = null; }); // keep the photos
  await saveTrip(env, trip);
  return json({ ok: true });
}

// Move a section of photos (and its text boxes) from one place of a trip to another place of the same trip.
// The browser sends both places' new arrangements; we check them against which photos really belong where.
async function moveSection(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw new HttpError(404, 'Trip not found.');
  const holder = (hid) => trip.places.find((p) => p.id === hid) || (trip.extras || []).find((x) => x.id === hid); // a place or an extra section
  const from = holder(body.fromPlace), to = holder(body.toPlace);
  if (!from || !to || from === to) throw new HttpError(400, 'Pick a different place in the same trip.');
  const idsOf = (h) => new Set(trip.photos.filter((p) => p.placeId === h.id || p.extraId === h.id).map((p) => p.id));
  const moving = new Set((Array.isArray(body.photoIds) ? body.photoIds : []).filter((x) => idsOf(from).has(x)));
  const toIsPlace = trip.places.includes(to);
  trip.photos.forEach((p) => { if (moving.has(p.id)) { p.placeId = toIsPlace ? to.id : null; p.extraId = toIsPlace ? null : to.id; } });
  if (moving.has(from.coverPhotoId)) { from.coverPhotoId = null; from.cropTile = null; from.cropBanner = null; }
  from.layout = cleanLayout(idsOf(from), body.fromSections);
  to.layout = cleanLayout(idsOf(to), body.toSections);
  await saveTrip(env, trip);
  return json({ from: from.layout, to: to.layout });
}

// The photo inbox: photos added to the trip without a place or section yet. Send some of them to a place or an extra section
// (they join the end of its photos). Photos that already belong somewhere are left alone.
async function sortPhotos(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const place = trip.places.find((p) => p.id === body.toId), extra = !place && (trip.extras || []).find((x) => x.id === body.toId);
  if (!place && !extra) throw new HttpError(400, 'Pick a place or section on this trip.');
  const want = new Set(Array.isArray(body.photoIds) ? body.photoIds : []);
  let n = 0;
  for (const p of trip.photos) {
    if (!want.has(p.id) || p.placeId || p.extraId) continue;
    if (place) p.placeId = place.id; else p.extraId = extra.id;
    n++;
  }
  await saveTrip(env, trip);
  return json({ moved: n });
}

// ---------- parts of a trip (e.g. Japan and Vietnam on one honeymoon): each has its own places and extra sections ----------
const MAX_PARTS = 12;
const partOf = (trip, v) => ((trip.parts || []).some((x) => x.id === v) ? v : null);

async function createPart(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const title = str(body.title, 60);
  if (!title) throw new HttpError(400, 'Give the part a name.');
  trip.parts = trip.parts || [];
  if (trip.parts.length >= MAX_PARTS) throw new HttpError(400, 'A trip can have up to ' + MAX_PARTS + ' parts.');
  const part = { id: uuid(), title };
  trip.parts.push(part);
  await saveTrip(env, trip);
  return json(part);
}

async function updatePart(env, id, partId, body) {
  const trip = await loadTrip(env, id);
  const part = trip && (trip.parts || []).find((x) => x.id === partId);
  if (!part) throw new HttpError(404, 'Part not found.');
  part.title = str(body.title, 60) || part.title;
  if (body.coverPhotoId !== undefined) { // the picture on the part's card (otherwise the first place's cover is used)
    const next = trip.photos.some((p) => p.id === body.coverPhotoId) ? body.coverPhotoId : null;
    if (next !== (part.coverPhotoId || null)) part.cropTile = null; // a new photo starts centered
    part.coverPhotoId = next;
  }
  if (body.cropTile !== undefined) part.cropTile = cropVal(body.cropTile);
  await saveTrip(env, trip);
  return json(part);
}

async function removePart(env, id, partId) {
  const trip = await loadTrip(env, id);
  if (!trip || !(trip.parts || []).some((x) => x.id === partId)) throw new HttpError(404, 'Part not found.');
  trip.parts = trip.parts.filter((x) => x.id !== partId);
  [...trip.places, ...(trip.extras || [])].forEach((o) => { if (o.partId === partId) o.partId = null; }); // nothing is deleted
  await saveTrip(env, trip);
  return json({ ok: true });
}

// ---------- extra sections of a trip page (e.g. Food): a title, notes and a photo arrangement like a place ----------
const MAX_EXTRAS = 10;
async function createExtra(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const title = str(body.title, 60);
  if (!title) throw new HttpError(400, 'Give the section a name.');
  trip.extras = trip.extras || [];
  if (trip.extras.length >= MAX_EXTRAS) throw new HttpError(400, 'A trip can have up to ' + MAX_EXTRAS + ' extra sections.');
  const extra = { id: uuid(), title, partId: partOf(trip, body.partId), notes: '', layout: null };
  trip.extras.push(extra);
  await saveTrip(env, trip);
  return json(extra);
}

function findExtra(trip, eid) {
  const extra = trip && (trip.extras || []).find((x) => x.id === eid);
  if (!extra) throw new HttpError(404, 'Section not found.');
  return extra;
}

async function updateExtra(env, id, eid, body) {
  const trip = await loadTrip(env, id);
  const extra = findExtra(trip, eid);
  extra.title = str(body.title, 60) || extra.title;
  if (body.partId !== undefined) extra.partId = partOf(trip, body.partId);
  await saveTrip(env, trip);
  return json(extra);
}

async function removeExtra(env, id, eid) {
  const trip = await loadTrip(env, id);
  findExtra(trip, eid);
  trip.extras = trip.extras.filter((x) => x.id !== eid);
  trip.photos.forEach((p) => { if (p.extraId === eid) p.extraId = null; }); // keep the photos
  await saveTrip(env, trip);
  return json({ ok: true });
}

async function extraExtra(env, id, eid, what, body) {
  const trip = await loadTrip(env, id);
  const extra = findExtra(trip, eid);
  if (what === 'notes') {
    extra.notes = str(body.notes, 50000);
    await saveTrip(env, trip);
    return json({ notes: extra.notes });
  }
  extra.layout = cleanLayout(new Set(trip.photos.filter((p) => p.extraId === extra.id).map((p) => p.id)), body.sections);
  await saveTrip(env, trip);
  return json(extra.layout);
}

async function placeExtra(env, id, pid, what, body) {
  const trip = await loadTrip(env, id);
  const place = trip && trip.places.find((p) => p.id === pid);
  if (!place) throw placeNotFound();
  if (what === 'cover') {
    const next = trip.photos.some((p) => p.id === body.photoId) ? body.photoId : null;
    if (next !== (place.coverPhotoId || null)) { place.cropTile = null; place.cropBanner = null; } // a new photo starts centered
    place.coverPhotoId = next;
    await saveTrip(env, trip);
    return json(place);
  }
  if (what === 'layout') {
    place.layout = cleanLayout(new Set(trip.photos.filter((p) => p.placeId === place.id).map((p) => p.id)), body.sections);
    await saveTrip(env, trip);
    return json(place.layout);
  }
  if (what === 'notes') {
    place.notes = str(body.notes, 50000);
    await saveTrip(env, trip);
    return json({ notes: place.notes });
  }
  if (body.cropTile !== undefined) place.cropTile = cropVal(body.cropTile);
  if (body.cropBanner !== undefined) place.cropBanner = cropVal(body.cropBanner);
  await saveTrip(env, trip);
  return json(place);
}

// ---------- photos (already uploaded to R2 through /api/upload; we record them) ----------
async function addPhoto(env, id, body) {
  const trip = await loadTrip(env, id);
  if (!trip) throw tripNotFound();
  const publicId = str(body.publicId, 300);
  if (!validKey(publicId)) throw new HttpError(400, 'That photo id isn’t valid.');
  if (trip.photos.some((p) => p.publicId === publicId)) return json(trip.photos.find((p) => p.publicId === publicId));
  const dim = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  const placeId = trip.places.some((p) => p.id === body.placeId) ? body.placeId : null;
  const extraId = !placeId && (trip.extras || []).some((x) => x.id === body.extraId) ? body.extraId : null;
  const photo = { id: uuid(), publicId, width: dim(body.width), height: dim(body.height), caption: '', placeId, extraId, ...(body.video === true ? { video: true } : {}) }; // a video is stored like a photo, flagged
  trip.photos.push(photo);
  if (!trip.coverPhotoId) trip.coverPhotoId = photo.id;
  await saveTrip(env, trip);
  return json(photo);
}

async function updatePhoto(env, id, phid, body) {
  const trip = await loadTrip(env, id);
  const photo = trip && trip.photos.find((p) => p.id === phid);
  if (!photo) throw new HttpError(404, 'Photo not found.');
  if (body.caption !== undefined) photo.caption = str(body.caption, 500);
  if (body.rotate !== undefined) photo.rotate = rotVal(body.rotate);
  if (body.placeId !== undefined) photo.placeId = trip.places.some((p) => p.id === body.placeId) ? body.placeId : null;
  await saveTrip(env, trip);
  return json(photo);
}

async function removePhoto(env, ctx, id, phid, canDeletePhotos) {
  const trip = await loadTrip(env, id);
  const photo = trip && trip.photos.find((p) => p.id === phid);
  if (!photo) throw new HttpError(404, 'Photo not found.');
  trip.photos = trip.photos.filter((p) => p !== photo);
  if (trip.coverPhotoId === photo.id) { trip.coverPhotoId = (trip.photos[0] && trip.photos[0].id) || null; trip.cropTile = trip.cropBanner = null; }
  (trip.extras || []).forEach((ex) => dropFromLayout(ex.layout, photo.id));
  (trip.parts || []).forEach((pt) => { if (pt.coverPhotoId === photo.id) { pt.coverPhotoId = null; pt.cropTile = null; } });
  trip.places.forEach((pl) => {
    if (pl.coverPhotoId === photo.id) { pl.coverPhotoId = null; pl.cropTile = pl.cropBanner = null; }
    if (pl.layout) pl.layout.sections.forEach((sec) => { sec.items = sec.items.filter((i) => i.photoId !== photo.id); }); // drop it from the arrangement
  });
  await saveTrip(env, trip);
  if (canDeletePhotos && ctx && ctx.waitUntil) ctx.waitUntil(destroyPhoto(env, photo.publicId));
  return json({ ok: true });
}
