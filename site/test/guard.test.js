// SAFETY CHECK: the local test copy uses your real Cloudinary account, so deleting a trip or photo there
// must NEVER delete the real image from Cloudinary. On the real site, it should.   Run with:  npm test
import assert from 'node:assert/strict';
import { handle } from '../worker/index.js';
import { sessionCookie } from '../worker/auth.js';

// a tiny in-memory stand-in for the D1 database
function fakeDb() {
  const trips = new Map(), meta = new Map();
  const stmt = (sql) => {
    let args = [];
    const s = {
      bind: (...a) => { args = a; return s; },
      async first() {
        if (/FROM trips WHERE id/.test(sql)) { const r = trips.get(args[0]); return r ? { json: r.json } : null; }
        if (/FROM meta WHERE key/.test(sql)) { const r = meta.get(args[0]); return r ? { json: r } : null; }
        return null;
      },
      async all() { return { results: /FROM trips ORDER BY/.test(sql) ? [...trips.values()].sort((a, b) => a.sort - b.sort).map((r) => ({ json: r.json })) : [] }; },
      async run() {
        if (/INSERT INTO trips/.test(sql)) trips.set(args[0], { sort: args[1], json: args[2] });
        else if (/INSERT INTO meta/.test(sql)) meta.set(args[0], args[1]);
        else if (/DELETE FROM trips/.test(sql)) trips.delete(args[0]);
        return {};
      },
    };
    return s;
  };
  return { prepare: stmt, batch: async (list) => list.map(() => ({})) };
}

const realFetch = globalThis.fetch;
let cloudinaryCalls = [];
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('https://api.cloudinary.com/')) { cloudinaryCalls.push(String(url)); return new Response('{}', { status: 200 }); }
  return realFetch(url, opts);
};

const env = { DB: fakeDb(), ADMIN_PASSWORD: 'guard-test-password', SESSION_SECRET: 'guard-test-secret', DEV_ADMIN: '1',
  CLOUDINARY_CLOUD_NAME: 'testcloud', CLOUDINARY_API_KEY: '123456789012345', CLOUDINARY_API_SECRET: 'testsecret' };
const cookie = (await sessionCookie(env, true)).split(';')[0];

async function call(origin, method, path, body) {
  const pending = [];
  const res = await handle(new Request(origin + '/api/' + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined }),
    env, { waitUntil: (p) => pending.push(p) });
  const data = await res.json();
  await Promise.all(pending); // let the background clean-up run
  return data;
}

async function scenario(origin) {
  cloudinaryCalls = [];
  const trip = await call(origin, 'POST', 'trips', { title: 'Guard test' });
  const a = await call(origin, 'POST', `trips/${trip.id}/photos`, { publicId: 'ember-aaaaaaaa-0001' });
  await call(origin, 'POST', `trips/${trip.id}/photos`, { publicId: 'ember-bbbbbbbb-0002' });
  await call(origin, 'DELETE', `trips/${trip.id}/photos/${a.id}`);   // delete one photo
  const afterPhoto = cloudinaryCalls.length;
  const b = (await call(origin, 'GET', 'data')).trips.find((x) => x.id === trip.id).photos[0];
  await call(origin, 'DELETE', `trips/${trip.id}`);                  // refused: a trip with photos can't be deleted
  await call(origin, 'DELETE', `trips/${trip.id}/photos/${b.id}`);  // delete the other photo, then the empty trip
  await call(origin, 'DELETE', `trips/${trip.id}`);
  return { afterPhoto, afterTrip: cloudinaryCalls.length };
}

let failed = false;
try {
  const local = await scenario('http://localhost:8788');
  assert.deepEqual(local, { afterPhoto: 0, afterTrip: 0 }, 'LOCAL copy contacted Cloudinary: ' + JSON.stringify(cloudinaryCalls));
  console.log('  ok   deleting a photo or a trip on localhost never touches Cloudinary');

  // on the real site, use the password cookie (DEV_ADMIN only works on localhost)
  const live = await scenario('https://ember.casa');
  assert.deepEqual(live, { afterPhoto: 1, afterTrip: 2 }, 'the real site should clean up Cloudinary: ' + JSON.stringify(live));
  assert.ok(cloudinaryCalls.every((u) => u.endsWith('/image/destroy')));
  console.log('  ok   on the real site, deleting a photo or trip does remove it from Cloudinary');
} catch (err) {
  failed = true;
  console.log('  FAIL', err.message);
}
globalThis.fetch = realFetch;
process.exitCode = failed ? 1 : 0;
