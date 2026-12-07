// End-to-end check of the API against a running local server.  Start it with `npm run dev`, then:  node test/api.test.js
// (uses the local test settings in .dev.vars; the Cloudinary upload itself needs real keys, so photos are recorded with fake ids)
import assert from 'node:assert/strict';

const BASE = process.env.BASE || 'http://localhost:8788';
import fs from 'node:fs';
// the password comes from your local-only .dev.vars (or TEST_PASSWORD), never from this file
const devVars = fs.existsSync('.dev.vars') ? fs.readFileSync('.dev.vars', 'utf8') : '';
const PASSWORD = process.env.TEST_PASSWORD || (devVars.match(/^ADMIN_PASSWORD=(.*)$/m) || [])[1]?.trim();
if (!PASSWORD) { console.error('Set ADMIN_PASSWORD in .dev.vars (or TEST_PASSWORD) first.'); process.exit(1); }
// if .dev.vars has a SITE_PASSWORD, the site is private: visitors must "unlock" it first
const SITE_PASSWORD = process.env.TEST_SITE_PASSWORD || (devVars.match(/^SITE_PASSWORD=(.*)$/m) || [])[1]?.trim() || '';
let cookie = '';   // the admin login
let viewCk = '';   // the site-password ("unlock") cookie
let passed = 0, failed = 0;

async function call(method, path, body, { auth = true, headers = {} } = {}) {
  const ck = [auth && cookie, viewCk].filter(Boolean).join('; ');
  const res = await fetch(BASE + '/api/' + path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(ck ? { cookie: ck } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, res };
}
// a trip can only be deleted once it is empty: take out everything in it, then delete it
async function dropTrip(id) {
  const tr = (await call('GET', 'data')).data.trips.find((x) => x.id === id);
  if (tr) {
    for (const p of tr.photos) await call('DELETE', `trips/${id}/photos/${p.id}`);
    for (const x of tr.extras || []) await call('DELETE', `trips/${id}/extras/${x.id}`);
    for (const x of tr.places) await call('DELETE', `trips/${id}/places/${x.id}`);
    for (const x of tr.parts || []) await call('DELETE', `trips/${id}/parts/${x.id}`);
  }
  return call('DELETE', 'trips/' + id);
}
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ', name); }
  catch (err) { failed++; console.log('  FAIL', name, '\n      ', err.message); }
}
const ok = (r, status = 200) => assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.data).slice(0, 160)}`);

let tripId, placeId, photoA, photoB;

await test('visitors can read the site but are not admins (after the site password, if there is one)', async () => {
  if (SITE_PASSWORD) { // a private site: strangers see nothing until they enter the password
    const locked = await call('GET', 'data', undefined, { auth: false });
    ok(locked, 401);
    assert.equal(locked.data.locked, true);
    assert.equal(locked.data.trips, undefined, 'a locked site must not reveal any trips');
    assert.ok(locked.data.site.title, 'the lock page can still show the site name');
    ok(await call('POST', 'unlock', { password: 'definitely-wrong' }, { auth: false }), 401);
    const u = await call('POST', 'unlock', { password: SITE_PASSWORD }, { auth: false });
    ok(u);
    viewCk = u.res.headers.get('set-cookie').split(';')[0];
    assert.ok(viewCk.startsWith('ember_view='));
  } else {
    console.log('        (no SITE_PASSWORD in .dev.vars: the site is public, so the password checks were skipped)');
  }
  const r = await call('GET', 'data', undefined, { auth: false });
  ok(r);
  assert.equal(r.data.admin, false);
  assert.equal(r.data.auth.password, true);
  assert.ok(Array.isArray(r.data.trips));
  assert.ok(r.data.groups.length >= 1);
});
await test('visitors cannot change anything', async () => {
  for (const [m, p, b] of [['POST', 'trips', { title: 'x' }], ['PUT', 'site', { title: 'x' }], ['PUT', 'groups', { groups: [] }], ['POST', 'uploadsign', {}], ['GET', 'destsearch?q=paris']]) {
    ok(await call(m, p, b, { auth: false }), 401);
  }
});
await test('a wrong password is refused, the right one logs in', async () => {
  ok(await call('POST', 'login', { password: 'nope' }, { auth: false }), 401);
  const r = await call('POST', 'login', { password: PASSWORD }, { auth: false });
  ok(r);
  cookie = r.res.headers.get('set-cookie').split(';')[0];
  assert.ok(cookie.startsWith('ember_sid='));
  assert.equal((await call('GET', 'data')).data.admin, true);
});
await test('the site password lets people look but not edit; admins do not need it; a forged pass is refused', async () => {
  if (!SITE_PASSWORD) return;
  assert.equal((await call('GET', 'data', undefined, { auth: false })).data.admin, false);
  ok(await call('POST', 'trips', { title: 'x' }, { auth: false }), 401);
  const kept = viewCk;
  try {
    viewCk = ''; // an admin who never entered the site password still sees everything
    const a = await call('GET', 'data');
    ok(a);
    assert.equal(a.data.admin, true);
    viewCk = 'ember_view=9999999999999.deadbeef'; // a made-up pass
    ok(await call('GET', 'data', undefined, { auth: false }), 401);
    viewCk = 'ember_view=' + cookie.split('=')[1]; // the admin cookie's value under the pass cookie's name is not a pass either
    ok(await call('GET', 'data', undefined, { auth: false }), 401);
  } finally {
    viewCk = kept; // never leave a test cookie behind for the next test
  }
});
await test('requests that come from another website are blocked', async () => {
  ok(await call('POST', 'trips', { title: 'evil' }, { headers: { Origin: 'https://evil.example' } }), 403);
});

await test('create a trip with where it went; positions from the picker are remembered', async () => {
  const r = await call('POST', 'trips', {
    title: 'API Test Trip', startDate: '2026-05-01', endDate: '2026-05-09', group: 'girls', summary: 'hello',
    destinations: [{ country: 'Iceland' }, { country: 'Iceland', city: 'Testville', lat: 64.15, lng: -21.94 }, { country: 'usa', state: 'Zzstate', lat: 31.3, lng: -98.5 }],
  });
  ok(r);
  tripId = r.data.id;
  assert.deepEqual(r.data.destinations, [{ country: 'Iceland', city: 'Testville' }, { country: 'United States', state: 'Zzstate' }]);
  assert.equal(r.data.group, 'girls');
  const d = (await call('GET', 'data')).data;
  assert.deepEqual(d.geoCenters['Iceland||Testville'], { lat: 64.15, lng: -21.94 });
  assert.deepEqual(d.geoCenters['United States|Zzstate'], { lat: 31.3, lng: -98.5 });
});
await test('a trip needs a title; an unknown group is dropped', async () => {
  ok(await call('POST', 'trips', { title: '   ' }), 400);
  const r = await call('PUT', `trips/${tripId}`, { group: 'no-such-group' });
  ok(r);
  assert.equal(r.data.group, '');
  await call('PUT', `trips/${tripId}`, { group: 'girls' });
});
await test('add a place: its country is looked up', async () => {
  const r = await call('POST', `trips/${tripId}/places`, { name: 'Reykjavik', lat: 64.15, lng: -21.94, date: '2026-05-02', endDate: '2026-05-04' });
  ok(r);
  placeId = r.data.id;
  assert.equal(r.data.country, 'Iceland');
  ok(await call('POST', `trips/${tripId}/places`, { name: 'No pin' }), 400);
});
await test('record photos (as if uploaded); the first becomes the trip cover; bad ids are refused', async () => {
  const a = await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-aaaaaaaa-0001', width: 4000, height: 3000, placeId });
  ok(a);
  photoA = a.data;
  assert.equal(photoA.placeId, placeId);
  const b = await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-bbbbbbbb-0002', width: 3000, height: 4000 });
  photoB = b.data;
  assert.equal(photoB.placeId, null);
  ok(await call('POST', `trips/${tripId}/photos`, { publicId: 'someone-elses-photo' }), 400);
  ok(await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-../../x' }), 400);
  assert.equal((await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-aaaaaaaa-0001' })).data.id, photoA.id, 'same photo twice is recorded once');
  const t = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId);
  assert.equal(t.coverPhotoId, photoA.id);
  assert.equal(t.photos.length, 2);
});
await test('captions, notes, covers and crops', async () => {
  assert.equal((await call('PUT', `trips/${tripId}/photos/${photoA.id}`, { caption: '  Blue Lagoon  ' })).data.caption, 'Blue Lagoon');
  assert.equal((await call('PUT', `trips/${tripId}/places/${placeId}/notes`, { notes: 'Great food.\n\nSee the harbour.' })).data.notes, 'Great food.\n\nSee the harbour.');
  ok(await call('PUT', `trips/${tripId}`, { cropTile: { x: 30, y: 70 } }));
  let t = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId);
  assert.deepEqual(t.cropTile, { x: 30, y: 70 });
  await call('PUT', `trips/${tripId}`, { coverPhotoId: photoB.id });
  t = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId);
  assert.equal(t.cropTile, null, 'a new cover photo starts centered');
  await call('PUT', `trips/${tripId}/places/${placeId}/cover`, { photoId: photoA.id });
  await call('PUT', `trips/${tripId}/places/${placeId}/crop`, { cropTile: { x: 10, y: 20 } });
  const pl = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId).places[0];
  assert.equal(pl.coverPhotoId, photoA.id);
  assert.deepEqual(pl.cropTile, { x: 10, y: 20 });
});
await test('a place’s photo arrangement (order, sizes, crops, sections) is saved and cleaned up', async () => {
  const c = (await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-cccccccc-0010', placeId })).data;
  const r = await call('PUT', `trips/${tripId}/places/${placeId}/layout`, { sections: [
    { title: '  Day one ', text: 'Wandered.', items: [
      { photoId: c.id, w: 2, h: 9, crop: { x: 150, y: 20 } },   // too tall -> 3, crop clamped
      { photoId: photoA.id, w: 0, h: 'x' },                      // nonsense sizes -> 1 x 1
      { photoId: photoB.id, w: 1, h: 1 },                        // belongs to the trip, not this place: ignored
      { photoId: 'nope', w: 1, h: 1 },                           // unknown photo: ignored
      { photoId: c.id, w: 1, h: 1 },                             // the same photo twice: ignored
    ] },
    { title: '', text: '', items: [] },                          // an empty section disappears
  ] });
  ok(r);
  assert.equal(r.data.sections.length, 1);
  assert.equal(r.data.sections[0].title, 'Day one');
  assert.deepEqual(r.data.sections[0].items, [{ photoId: c.id, w: 2, h: 3, crop: { x: 100, y: 20 }, zoom: 1 }, { photoId: photoA.id, w: 1, h: 1, crop: null, zoom: 1 }]);
  const pl = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId).places[0];
  assert.equal(pl.layout.sections[0].items.length, 2, 'the arrangement comes back with the trip');
  ok(await call('PUT', `trips/${tripId}/places/nope/layout`, { sections: [] }), 404);
  ok(await call('DELETE', `trips/${tripId}/photos/${c.id}`));
  const after = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId).places[0];
  assert.deepEqual(after.layout.sections[0].items.map((i) => i.photoId), [photoA.id], 'a deleted photo leaves the arrangement');
});
await test('sections keep their titles and text (even with no photos yet) and photos can move between them', async () => {
  const d = (await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-dddddddd-0011', placeId })).data;
  const r = await call('PUT', `trips/${tripId}/places/${placeId}/layout`, { sections: [
    { id: 'sec-morning', title: ' Morning ', text: 'Slow start.', items: [{ photoId: photoA.id, w: 2, h: 1 }] },
    { title: 'Evening', text: '', items: [] },                                   // a titled section with no photos yet is kept
    { title: '', text: '', items: [] },                                           // a blank one is not
  ] });
  ok(r);
  assert.deepEqual(r.data.sections.map((x) => [x.title, x.items.length]), [['Morning', 1], ['Evening', 0]]);
  assert.equal(r.data.sections[0].id, 'sec-morning');
  assert.match(r.data.sections[1].id, /^[\w-]{4,64}$/, 'a new section gets an id');
  // move the photo to the evening section and add another one there
  const eve = r.data.sections[1].id;
  const r2 = await call('PUT', `trips/${tripId}/places/${placeId}/layout`, { sections: [
    { id: 'sec-morning', title: 'Morning', text: 'Slow start.', items: [] },
    { id: eve, title: 'Evening', text: '', items: [{ photoId: photoA.id, w: 1, h: 1 }, { photoId: d.id, w: 1, h: 2 }] },
  ] });
  ok(r2);
  assert.deepEqual(r2.data.sections.map((x) => x.items.map((i) => i.photoId)), [[], [photoA.id, d.id]]);
  ok(await call('DELETE', `trips/${tripId}/photos/${d.id}`));
  const after = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId).places[0].layout;
  assert.deepEqual(after.sections[1].items.map((i) => i.photoId), [photoA.id], 'a deleted photo leaves its section');
});
await test('deleting a photo tidies up covers; deleting a place keeps its photos', async () => {
  ok(await call('DELETE', `trips/${tripId}/photos/${photoA.id}`));
  let t = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId);
  assert.equal(t.places[0].coverPhotoId, null);
  assert.equal(t.photos.length, 1);
  await call('POST', `trips/${tripId}/photos`, { publicId: 'ember-cccccccc-0003', placeId });
  ok(await call('DELETE', `trips/${tripId}/places/${placeId}`));
  t = (await call('GET', 'data')).data.trips.find((x) => x.id === tripId);
  assert.equal(t.places.length, 0);
  assert.ok(t.photos.every((p) => p.placeId === null));
});
await test('the upload signature is produced for the browser (or a clear message if Cloudinary keys are missing)', async () => {
  const r = await call('POST', 'uploadsign', {});
  if ((await call('GET', 'data', undefined, { auth: false })).data.photosReady === false) {
    assert.equal(r.status, 500);
    assert.match(r.data.error, /Cloudinary/);
    console.log('        (Cloudinary keys are placeholders in .dev.vars, so the signature itself was not checked)');
    return;
  }
  ok(r);
  assert.match(r.data.public_id, /^ember-[0-9a-f-]{36}$/);
  assert.match(r.data.signature, /^[0-9a-f]{40}$/);
  assert.ok(r.data.cloudName);
  assert.ok(r.data.timestamp > 1700000000);
  assert.equal(r.data.apiSecret, undefined, 'the secret must never be sent to the browser');
  const secret = (devVars.match(/^CLOUDINARY_API_SECRET=(.*)$/m) || [])[1]?.trim();
  assert.ok(!secret || !JSON.stringify((await call('GET', 'data', undefined, { auth: false })).data).includes(secret), 'the secret must not appear in public data');
});
await test('the map key and site title can be edited', async () => {
  const key = (await call('GET', 'data')).data.groups;
  const r = await call('PUT', 'groups', { groups: [...key, { name: 'Test group', color: '#112233' }] });
  ok(r);
  assert.equal(r.data.length, key.length + 1);
  ok(await call('PUT', 'groups', { groups: [{ name: '', color: 'red' }] }), 400);
  ok(await call('PUT', 'groups', { groups: key }));
  assert.equal((await call('PUT', 'site', { title: 'Ember Travels', tagline: 'Hi' })).data.title, 'Ember Travels');
  await call('PUT', 'site', { title: 'The Ember’s', tagline: 'Places we have been, and the stories that go with them.' });
});
await test('place search, trip-location search and map click work (needs internet)', async () => {
  const g = await call('GET', 'geocode?q=Eiffel%20Tower');
  ok(g);
  assert.ok(g.data.length > 0 && Number.isFinite(g.data[0].lat));
  const d = await call('GET', 'destsearch?q=Kioto');
  ok(d);
  assert.ok(d.data.some((x) => x.city === 'Kyoto' && x.country === 'Japan'), JSON.stringify(d.data));
  const f = await call('GET', 'destfrom?lat=35.01&lng=135.77');
  ok(f);
  assert.equal(f.data.country, 'Japan');
  assert.equal((await call('GET', 'destfrom?lat=0&lng=-140')).data, null);
});
await test('extra sections: add a section, entries, photos (fake ids), arrange, reorder, delete', async () => {
  const d0 = (await call('GET', 'data')).data;
  assert.ok(Array.isArray(d0.entries));
  const areas = d0.site.areas;
  assert.ok(areas.some((a) => a.type === 'travel') && areas.some((a) => a.id === 'year-wrapped') && areas.some((a) => a.id === 'projects'));
  for (const [m, p, b] of [['PUT', 'areas', { areas }], ['POST', 'entries', { area: 'projects', title: 'x' }], ['PUT', 'areas/projects/order', { ids: [] }]]) ok(await call(m, p, b, { auth: false }), 401);
  // a new section
  const added = await call('PUT', 'areas', { areas: [...areas, { title: 'Recipes Test', type: 'long' }] });
  ok(added);
  const rec = added.data.find((a) => a.title === 'Recipes Test');
  assert.equal(rec.id, 'recipes-test'); assert.equal(rec.type, 'long');
  ok(await call('PUT', 'areas', { areas: [{ title: 'Only', type: 'pages' }] }), 400); // the travel section can't go
  ok(await call('PUT', 'areas', { areas: [...areas, { title: '' }] }), 400);
  // entries
  ok(await call('POST', 'entries', { area: 'travels', title: 'x' }), 400);
  ok(await call('POST', 'entries', { area: 'projects', title: '  ' }), 400);
  const e1 = (await call('POST', 'entries', { area: 'year-wrapped', title: 'Test 2099', year: 2099, summary: 'sum' })).data;
  const e2 = (await call('POST', 'entries', { area: 'recipes-test', title: 'First' })).data;
  const e3 = (await call('POST', 'entries', { area: 'recipes-test', title: 'Second' })).data;
  assert.equal(e1.year, 2099); assert.deepEqual(e1.photos, []);
  assert.equal((await call('PUT', 'entries/' + e1.id, { title: 'Test 2099 b', summary: 'new' })).data.title, 'Test 2099 b');
  // photos use fake ids only (never a real one), and the first becomes the cover
  ok(await call('POST', 'entries/' + e1.id + '/photos', { publicId: 'not-ember-1' }), 400);
  const pa = (await call('POST', 'entries/' + e1.id + '/photos', { publicId: 'ember-faketest-ea1', width: 800, height: 600 })).data;
  const pb = (await call('POST', 'entries/' + e1.id + '/photos', { publicId: 'ember-faketest-eb2', width: 600, height: 800 })).data;
  let e = (await call('GET', 'data')).data.entries.find((x) => x.id === e1.id);
  assert.equal(e.coverPhotoId, pa.id);
  assert.equal((await call('PUT', 'entries/' + e1.id, { coverPhotoId: pb.id, cropTile: { x: 10, y: 20 } })).data.coverPhotoId, pb.id);
  assert.equal((await call('PUT', 'entries/' + e1.id, { coverPhotoId: pa.id })).data.cropTile, null); // new cover starts centered
  assert.equal((await call('PUT', 'entries/' + e1.id + '/photos/' + pa.id, { caption: 'hello' })).data.caption, 'hello');
  assert.equal((await call('PUT', 'entries/' + e1.id + '/notes', { notes: 'Some notes' })).data.notes, 'Some notes');
  const lay = (await call('PUT', 'entries/' + e1.id + '/layout', { sections: [{ title: 'S', items: [{ photoId: pb.id, w: 9, h: 2 }, { photoId: 'bogus' }, { photoId: pa.id }] }] })).data;
  assert.equal(lay.sections[0].items.length, 2); assert.equal(lay.sections[0].items[0].w, 3);
  // order of a long section
  ok(await call('PUT', 'areas/recipes-test/order', { ids: [e3.id, e2.id] }));
  const mine = (await call('GET', 'data')).data.entries.filter((x) => x.area === 'recipes-test').map((x) => x.id);
  assert.deepEqual(mine, [e3.id, e2.id]);
  // removing a photo clears it from the cover and the arrangement
  ok(await call('DELETE', 'entries/' + e1.id + '/photos/' + pa.id));
  e = (await call('GET', 'data')).data.entries.find((x) => x.id === e1.id);
  assert.equal(e.photos.length, 1); assert.equal(e.coverPhotoId, pb.id);
  assert.ok(!JSON.stringify(e.layout).includes(pa.id));
  // a photo-gallery section: photos go straight on its page; it can be removed while empty, not once it has photos
  const cur = async () => (await call('GET', 'data')).data.site.areas;
  const without = async (id) => (await cur()).filter((a) => a.id !== id);
  let g = (await call('PUT', 'areas', { areas: [...(await cur()), { title: 'Gallery Test', type: 'gallery' }] })).data.find((a) => a.title === 'Gallery Test');
  assert.equal(g.type, 'gallery');
  await call('POST', 'entries', { area: g.id, title: 'Gallery Test' });
  ok(await call('PUT', 'areas', { areas: await without(g.id) })); // an empty gallery goes
  g = (await call('PUT', 'areas', { areas: [...(await cur()), { title: 'Gallery Test', type: 'gallery' }] })).data.find((a) => a.title === 'Gallery Test');
  const ge = (await call('POST', 'entries', { area: g.id, title: 'Gallery Test' })).data;
  ok(await call('POST', 'entries/' + ge.id + '/photos', { publicId: 'ember-faketest-gal1', width: 800, height: 600 }));
  ok(await call('PUT', 'areas', { areas: await without(g.id) }), 400); // with photos it stays
  ok(await call('DELETE', 'entries/' + ge.id));
  ok(await call('PUT', 'areas', { areas: await without(g.id) }));
  // a section with pages in it can't be removed; once they're deleted it can
  ok(await call('PUT', 'areas', { areas }), 400);
  ok(await call('DELETE', 'entries/' + e2.id));
  ok(await call('DELETE', 'entries/' + e3.id));
  ok(await call('PUT', 'areas', { areas }));
  const left = (await call('GET', 'data')).data.entries;
  assert.ok(!left.some((x) => x.id === e2.id || x.id === e3.id));
  ok(await call('DELETE', 'entries/' + e1.id));
  assert.ok(!(await call('GET', 'data')).data.entries.some((x) => x.id === e1.id));
  ok(await call('DELETE', 'entries/' + e1.id), 404);
});
await test('text blocks and sub-sections are kept; a text block holds no photos', async () => {
  const e = (await call('POST', 'entries', { area: 'projects', title: 'ZZ layout test' })).data;
  const p = (await call('POST', 'entries/' + e.id + '/photos', { publicId: 'ember-faketest-lv1', width: 10, height: 10 })).data;
  const lay = (await call('PUT', 'entries/' + e.id + '/layout', { sections: [
    { id: 'sec-main', title: 'Main', items: [{ photoId: p.id }] },
    { id: 'sec-sub', title: 'Sub', level: 2, items: [] },
    { id: 'sec-text', text: 'Only words', textOnly: true, items: [{ photoId: p.id }] },
    { id: 'sec-empty', textOnly: true },
  ] })).data;
  assert.deepEqual(lay.sections.map((x) => [x.id, x.level, x.textOnly, x.items.length]), [['sec-main', 1, false, 1], ['sec-sub', 2, false, 0], ['sec-text', 1, true, 0]]);
  ok(await call('DELETE', 'entries/' + e.id));
});
await test('text boxes in a photo grid are kept, cleaned and survive photo deletes', async () => {
  const e = (await call('POST', 'entries', { area: 'projects', title: 'ZZ textbox test' })).data;
  const p = (await call('POST', 'entries/' + e.id + '/photos', { publicId: 'ember-faketest-tb1', width: 10, height: 10 })).data;
  const lay = (await call('PUT', 'entries/' + e.id + '/layout', { sections: [{ id: 'sec-tb', items: [
    { textId: 'box-1', text: 'Hello <b>there</b>', w: 5, h: 2 }, { photoId: p.id }, { textId: 'box-1', text: 'dup' }, { textId: 'box-2', text: '   ' }, { textId: 'x', text: 'short id' },
  ] }] })).data;
  assert.equal(lay.sections[0].items.length, 2);
  assert.deepEqual(lay.sections[0].items[0], { textId: 'box-1', text: 'Hello <b>there</b>', w: 3, h: 2 });
  ok(await call('DELETE', 'entries/' + e.id + '/photos/' + p.id));
  const after = (await call('GET', 'data')).data.entries.find((x) => x.id === e.id);
  assert.equal(after.layout.sections[0].items.length, 1);
  assert.equal(after.layout.sections[0].items[0].textId, 'box-1');
  ok(await call('DELETE', 'entries/' + e.id));
});
await test('a section can move to another place of the same trip, photos included', async () => {
  const t = (await call('POST', 'trips', { title: 'ZZ move test' })).data;
  const a = (await call('POST', 'trips/' + t.id + '/places', { name: 'ZZ Kyoto', lat: 35, lng: 135 })).data;
  const b = (await call('POST', 'trips/' + t.id + '/places', { name: 'ZZ Tokyo', lat: 35.6, lng: 139.7 })).data;
  const ph = [];
  for (const n of ['m1', 'm2', 'm3']) ph.push((await call('POST', 'trips/' + t.id + '/photos', { publicId: 'ember-faketest-' + n, width: 10, height: 10, placeId: a.id })).data);
  const sec = { id: 'sec-moved', title: 'Temples', items: [{ photoId: ph[0].id }, { photoId: ph[1].id }, { textId: 'tx-1234', text: 'hi' }] };
  const stay = { id: 'sec-stay', title: 'Food', items: [{ photoId: ph[2].id }] };
  const body = { fromPlace: a.id, toPlace: b.id, photoIds: [ph[0].id, ph[1].id, ph[2].id.replace(/./, 'x')], fromSections: [stay], toSections: [sec] };
  ok(await call('PUT', 'trips/' + t.id + '/move-section', { ...body, toPlace: a.id }), 400);
  ok(await call('PUT', 'trips/' + t.id + '/move-section', body));
  const got = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id);
  const where = (n) => got.photos.find((p) => p.id === ph[n].id).placeId;
  assert.deepEqual([where(0), where(1), where(2)], [b.id, b.id, a.id]);
  assert.deepEqual(got.places.find((p) => p.id === b.id).layout.sections[0].items.map((i) => i.photoId || i.textId), [ph[0].id, ph[1].id, 'tx-1234']);
  assert.deepEqual(got.places.find((p) => p.id === a.id).layout.sections.map((x) => x.title), ['Food']);
  ok(await dropTrip(t.id));
});
await test('extra sections on a trip page (Food): create, photos, notes, layout, move to and from a place', async () => {
  const t = (await call('POST', 'trips', { title: 'ZZ extras test' })).data;
  assert.deepEqual(t.extras, []);
  const pl = (await call('POST', 'trips/' + t.id + '/places', { name: 'ZZ Osaka', lat: 34.7, lng: 135.5 })).data;
  ok(await call('POST', 'trips/' + t.id + '/extras', { title: '  ' }), 400);
  const ex = (await call('POST', 'trips/' + t.id + '/extras', { title: 'Food' })).data;
  assert.equal(ex.title, 'Food');
  const p1 = (await call('POST', 'trips/' + t.id + '/photos', { publicId: 'ember-faketest-x1', width: 5, height: 5, extraId: ex.id })).data;
  const p2 = (await call('POST', 'trips/' + t.id + '/photos', { publicId: 'ember-faketest-x2', width: 5, height: 5, placeId: pl.id })).data;
  assert.equal(p1.extraId, ex.id); assert.equal(p1.placeId, null);
  assert.equal((await call('PUT', 'trips/' + t.id + '/extras/' + ex.id, { title: 'Food & drink' })).data.title, 'Food & drink');
  assert.equal((await call('PUT', 'trips/' + t.id + '/extras/' + ex.id + '/notes', { notes: 'Ramen!' })).data.notes, 'Ramen!');
  const lay = (await call('PUT', 'trips/' + t.id + '/extras/' + ex.id + '/layout', { sections: [{ id: 'sec-food', title: 'Ramen', items: [{ photoId: p1.id }, { photoId: p2.id }, { textId: 'tx-food1', text: 'Best bowl' }] }] })).data;
  assert.deepEqual(lay.sections[0].items.map((i) => i.photoId || i.textId), [p1.id, 'tx-food1']); // p2 belongs to the place, not here
  // move the place photo into Food, then the Food photo to the place
  ok(await call('PUT', 'trips/' + t.id + '/move-section', { fromPlace: pl.id, toPlace: ex.id, photoIds: [p2.id], fromSections: [], toSections: [{ id: 'sec-food', title: 'Ramen', items: [{ photoId: p1.id }, { photoId: p2.id }] }] }));
  let got = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id);
  assert.deepEqual(got.photos.map((p) => [p.placeId, p.extraId]), [[null, ex.id], [null, ex.id]]);
  ok(await call('PUT', 'trips/' + t.id + '/move-section', { fromPlace: ex.id, toPlace: pl.id, photoIds: [p1.id], fromSections: [{ id: 'sec-food', title: 'Ramen', items: [{ photoId: p2.id }] }], toSections: [{ id: 'sec-pl', items: [{ photoId: p1.id }] }] }));
  got = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id);
  assert.equal(got.photos.find((p) => p.id === p1.id).placeId, pl.id);
  assert.equal(got.photos.find((p) => p.id === p1.id).extraId, null);
  // deleting a photo tidies the section's arrangement; deleting the section keeps the photos
  ok(await call('DELETE', 'trips/' + t.id + '/photos/' + p2.id));
  got = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id);
  assert.ok(!JSON.stringify(got.extras[0].layout).includes(p2.id));
  ok(await call('DELETE', 'trips/' + t.id + '/extras/' + ex.id));
  got = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id);
  assert.deepEqual(got.extras, []); assert.equal(got.photos.length, 1);
  ok(await call('PUT', 'trips/' + t.id + '/extras/nope/notes', { notes: 'x' }), 404);
  ok(await dropTrip(t.id));
});
await test('parts of a trip (Japan, Vietnam): places and sections can belong to a part', async () => {
  const t = (await call('POST', 'trips', { title: 'ZZ parts test' })).data;
  assert.deepEqual(t.parts, []);
  ok(await call('POST', 'trips/' + t.id + '/parts', { title: ' ' }), 400);
  const jp = (await call('POST', 'trips/' + t.id + '/parts', { title: 'Japan' })).data;
  const vn = (await call('POST', 'trips/' + t.id + '/parts', { title: 'Vietnam' })).data;
  const p1 = (await call('POST', 'trips/' + t.id + '/places', { name: 'ZZ Tokyo', lat: 35.6, lng: 139.7, partId: jp.id })).data;
  const p2 = (await call('POST', 'trips/' + t.id + '/places', { name: 'ZZ Hanoi', lat: 21, lng: 105.8, partId: 'not-a-part' })).data;
  assert.equal(p1.partId, jp.id); assert.equal(p2.partId, null);
  assert.equal((await call('PUT', 'trips/' + t.id + '/places/' + p2.id, { name: 'ZZ Hanoi', lat: 21, lng: 105.8, partId: vn.id })).data.partId, vn.id);
  const ex = (await call('POST', 'trips/' + t.id + '/extras', { title: 'Food', partId: jp.id })).data;
  assert.equal(ex.partId, jp.id);
  assert.equal((await call('PUT', 'trips/' + t.id + '/extras/' + ex.id, { title: 'Food', partId: vn.id })).data.partId, vn.id);
  assert.equal((await call('PUT', 'trips/' + t.id + '/parts/' + jp.id, { title: 'Japan 2026' })).data.title, 'Japan 2026');
  ok(await call('PUT', 'trips/' + t.id + '/parts/nope', { title: 'x' }), 404);
  // deleting a part deletes nothing: its places and sections go back onto the trip
  ok(await call('DELETE', 'trips/' + t.id + '/parts/' + vn.id));
  const got = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id);
  assert.deepEqual(got.parts.map((x) => x.title), ['Japan 2026']);
  assert.equal(got.places.length, 2); assert.equal(got.places.find((p) => p.id === p2.id).partId, null);
  assert.equal(got.extras[0].partId, null);
  ok(await dropTrip(t.id));
});
await test('a photo can be rotated (trip photos and entry photos); only quarter turns are kept', async () => {
  const t = (await call('POST', 'trips', { title: 'ZZ rotate test' })).data;
  const p = (await call('POST', 'trips/' + t.id + '/photos', { publicId: 'ember-faketest-rot1', width: 4, height: 3 })).data;
  assert.equal((await call('PUT', 'trips/' + t.id + '/photos/' + p.id, { rotate: 90 })).data.rotate, 90);
  assert.equal((await call('PUT', 'trips/' + t.id + '/photos/' + p.id, { rotate: 100 })).data.rotate, 90);   // rounds to the nearest quarter turn
  assert.equal((await call('PUT', 'trips/' + t.id + '/photos/' + p.id, { rotate: -90 })).data.rotate, 270);
  assert.equal((await call('PUT', 'trips/' + t.id + '/photos/' + p.id, { rotate: 'abc' })).data.rotate, 0);
  ok(await dropTrip(t.id));
  const e = (await call('POST', 'entries', { area: 'projects', title: 'ZZ rotate entry' })).data;
  const q = (await call('POST', 'entries/' + e.id + '/photos', { publicId: 'ember-faketest-rot2', width: 4, height: 3 })).data;
  assert.equal((await call('PUT', 'entries/' + e.id + '/photos/' + q.id, { rotate: 180 })).data.rotate, 180);
  ok(await call('DELETE', 'entries/' + e.id));
});
await test('a photo tile keeps its zoom-in (100% to 300%)', async () => {
  const e = (await call('POST', 'entries', { area: 'projects', title: 'ZZ zoom test' })).data;
  const p = (await call('POST', 'entries/' + e.id + '/photos', { publicId: 'ember-faketest-zm1', width: 4, height: 3 })).data;
  const z = async (v) => (await call('PUT', 'entries/' + e.id + '/layout', { sections: [{ id: 'sec-zm', items: [{ photoId: p.id, zoom: v }] }] })).data.sections[0].items[0].zoom;
  assert.equal(await z(1.5), 1.5); assert.equal(await z(99), 3); assert.equal(await z(0.5), 1); assert.equal(await z('x'), 1);
  ok(await call('DELETE', 'entries/' + e.id));
});
await test('a video is recorded like a photo, flagged as a video', async () => {
  const e = (await call('POST', 'entries', { area: 'projects', title: 'ZZ video test' })).data;
  const v = (await call('POST', 'entries/' + e.id + '/photos', { publicId: 'ember-faketest-vid1', width: 1920, height: 1080, video: true })).data;
  const p = (await call('POST', 'entries/' + e.id + '/photos', { publicId: 'ember-faketest-vid2', width: 4, height: 3 })).data;
  assert.equal(v.video, true); assert.equal(p.video, undefined);
  ok(await call('DELETE', 'entries/' + e.id)); // (local copy never deletes from Cloudinary)
});
await test('cover photos zoom in, a part has its own cover, and a front-page card can use any photo or a new one', async () => {
  const t = (await call('POST', 'trips', { title: 'ZZ cover test' })).data;
  const p = (await call('POST', 'trips/' + t.id + '/photos', { publicId: 'ember-faketest-cv1', width: 4, height: 3 })).data;
  const put = async (crop) => (await call('PUT', 'trips/' + t.id, { coverPhotoId: p.id, cropTile: crop })).data.cropTile;
  assert.deepEqual(await put({ x: 20, y: 30, z: 2 }), { x: 20, y: 30, z: 2 });
  assert.deepEqual(await put({ x: 20, y: 30, z: 99 }), { x: 20, y: 30, z: 3 });
  assert.deepEqual(await put({ x: 20, y: 30, z: 1 }), { x: 20, y: 30 });   // no zoom is not stored
  assert.deepEqual(await put({ x: 20, y: 30, z: 'x' }), { x: 20, y: 30 });
  // a part's cover
  const part = (await call('POST', 'trips/' + t.id + '/parts', { title: 'Japan' })).data;
  const up = (await call('PUT', 'trips/' + t.id + '/parts/' + part.id, { coverPhotoId: p.id, cropTile: { x: 10, y: 90, z: 1.5 } })).data;
  assert.equal(up.coverPhotoId, p.id); assert.deepEqual(up.cropTile, { x: 10, y: 90, z: 1.5 });
  assert.equal((await call('PUT', 'trips/' + t.id + '/parts/' + part.id, { coverPhotoId: 'nope' })).data.coverPhotoId, null);
  assert.equal((await call('PUT', 'trips/' + t.id + '/parts/' + part.id, { coverPhotoId: p.id })).data.title, 'Japan', 'the name stays when only the cover is sent');
  await call('DELETE', 'trips/' + t.id + '/photos/' + p.id);
  const after = (await call('GET', 'data')).data.trips.find((x) => x.id === t.id).parts[0];
  assert.ok(!after.coverPhotoId, 'deleting the photo clears the part cover');
  ok(await dropTrip(t.id));
  // a card on the front page
  const areas = (await call('GET', 'data')).data.site.areas;
  ok(await call('PUT', 'areas/projects/cover', { photoId: 'abcd1234', crop: { x: 5, y: 6, z: 2 } }));
  let site = (await call('GET', 'data')).data.site.areas.find((a) => a.id === 'projects');
  assert.deepEqual(site.cover, { photoId: 'abcd1234', crop: { x: 5, y: 6, z: 2 } });
  ok(await call('PUT', 'areas/projects/cover', { publicId: 'ember-faketest-card1', width: 800, height: 600 }));
  site = (await call('GET', 'data')).data.site.areas.find((a) => a.id === 'projects');
  assert.equal(site.cover.publicId, 'ember-faketest-card1');
  ok(await call('PUT', 'areas/projects/cover', { publicId: 'someone-elses' }), 400);
  ok(await call('PUT', 'areas/nope/cover', { clear: true }), 404);
  ok(await call('PUT', 'areas/projects/cover', { photoId: 'abcd1234' }, { auth: false }), 401);
  ok(await call('PUT', 'areas', { areas }));   // saving the sections keeps the card's photo
  site = (await call('GET', 'data')).data.site.areas.find((a) => a.id === 'projects');
  assert.ok(site.cover, 'renaming or reordering sections keeps the chosen card photo');
  ok(await call('PUT', 'areas/projects/cover', { clear: true }));
  assert.ok(!(await call('GET', 'data')).data.site.areas.find((a) => a.id === 'projects').cover);
});
await test('the photo inbox: photos with no place can be sorted into a place or a section', async () => {
  const tr = (await call('POST', 'trips', { title: 'Inbox Test', startDate: '2026-01-01' })).data;
  const pl = (await call('POST', `trips/${tr.id}/places`, { name: 'Somewhere', lat: 10, lng: 10 })).data;
  const ex = (await call('POST', `trips/${tr.id}/extras`, { title: 'Food' })).data;
  const a = (await call('POST', `trips/${tr.id}/photos`, { publicId: 'ember-faketest-in1', width: 800, height: 600 })).data;
  const b = (await call('POST', `trips/${tr.id}/photos`, { publicId: 'ember-faketest-in2', width: 800, height: 600 })).data;
  assert.equal(a.placeId, null); assert.equal(a.extraId, null);
  ok(await call('PUT', `trips/${tr.id}/sort-photos`, { photoIds: [a.id], toId: 'nope' }), 400);
  ok(await call('PUT', `trips/${tr.id}/sort-photos`, { photoIds: [a.id], toId: pl.id }, { auth: false }), 401);
  assert.equal((await call('PUT', `trips/${tr.id}/sort-photos`, { photoIds: [a.id], toId: pl.id })).data.moved, 1);
  assert.equal((await call('PUT', `trips/${tr.id}/sort-photos`, { photoIds: [a.id, b.id], toId: ex.id })).data.moved, 1); // a already has a home
  const now = (await call('GET', 'data')).data.trips.find((x) => x.id === tr.id).photos;
  assert.equal(now.find((p) => p.id === a.id).placeId, pl.id);
  assert.equal(now.find((p) => p.id === b.id).extraId, ex.id);
  ok(await call('DELETE', `trips/${tr.id}`), 400); // still has things in it
  ok(await dropTrip(tr.id));
});
await test('logging out ends the session; deleting the trip works', async () => {
  ok(await dropTrip(tripId));
  assert.ok(!(await call('GET', 'data')).data.trips.some((t) => t.id === tripId));
  const out = await call('POST', 'logout', {});
  ok(out);
  const old = cookie;
  cookie = out.res.headers.get('set-cookie').split(';')[0]; // the cleared cookie
  assert.equal((await call('GET', 'data')).data.admin, false);
  cookie = old; // (a stolen old cookie is not revoked server-side; it simply expires)
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exitCode = failed ? 1 : 0;
