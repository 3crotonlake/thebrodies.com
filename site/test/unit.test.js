// Run with:  npm test
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { signParams } from '../worker/cloudinary.js';
import { cleanDestinations, centerKey, learnCenters } from '../worker/geo.js';
import { accessOk, isAdmin, passwordOk, sessionCookie, canView, viewCookie, gateOn, sitePasswordOk } from '../worker/auth.js';
import { cropVal } from '../worker/util.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ', name); }
  catch (err) { console.log('  FAIL', name, '\n      ', err.message); process.exitCode = 1; }
}

// ---------- Cloudinary signatures ----------
await test('signature matches the SHA-1 of the sorted parameters + secret', async () => {
  const params = { timestamp: 1315060510, public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' };
  const expected = createHash('sha1').update('eager=w_400,h_300,c_pad|w_260,h_200,c_crop&public_id=sample_image&timestamp=1315060510abcd').digest('hex');
  assert.equal(await signParams(params, 'abcd'), expected);
});
await test('signature matches the example in Cloudinary’s documentation', async () => {
  const params = { timestamp: 1315060510, public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' };
  assert.equal(await signParams(params, 'abcd'), 'bfd09f95f331f558cbd1320e67aa8d488770583e');
});
await test('empty parameters are left out of the signature', async () => {
  assert.equal(await signParams({ a: '1', b: '', c: undefined }, 's'), await signParams({ a: '1' }, 's'));
});

// ---------- trip locations ----------
await test('"USA" becomes United States and duplicates merge', () => {
  const out = cleanDestinations([{ country: 'usa', state: 'Texas' }, { country: 'United States', state: 'texas' }, { country: 'Japan', city: 'Kyoto' }, { country: 'Japan', city: 'kyoto' }]);
  assert.deepEqual(out.map((d) => centerKey(d)), ['United States|Texas', 'Japan||Kyoto']);
});
await test('a city replaces its plain country; a state keeps only the US', () => {
  assert.deepEqual(cleanDestinations([{ country: 'Iceland' }, { country: 'Iceland', city: 'Reykjavik' }]), [{ country: 'Iceland', city: 'Reykjavik' }]);
  assert.deepEqual(cleanDestinations([{ country: 'France', state: 'Anything' }]), [{ country: 'France' }]);
  assert.deepEqual(cleanDestinations([{ country: 'United States' }, { country: 'United States', state: 'Colorado' }]), [{ country: 'United States', state: 'Colorado' }]);
});
await test('exact positions from the picker are remembered, bad ones ignored', () => {
  const centers = {};
  learnCenters(centers, [{ country: 'Japan', city: 'Kyoto', lat: 35.01, lng: 135.77 }, { country: 'France', lat: 'x', lng: 2 }, { country: 'Italy', lat: 95, lng: 0 }]);
  assert.deepEqual(centers, { 'Japan||Kyoto': { lat: 35.01, lng: 135.77 } });
});
await test('crop focal points are clamped to 0-100', () => {
  assert.deepEqual(cropVal({ x: 150, y: -5 }), { x: 100, y: 0 });
  assert.equal(cropVal({ x: 'a', y: 1 }), null);
  assert.equal(cropVal(null), null, 'null means no crop, not top-left');
  assert.equal(cropVal(undefined), null);
  assert.equal(cropVal({ x: 0, y: 0 }) && 'ok', 'ok', 'a real top-left crop is still allowed');
  assert.equal(cropVal({ x: 10 }), null, 'half a crop is no crop');
});

// ---------- password login ----------
const pwEnv = { ADMIN_PASSWORD: 'unit-test-password', SESSION_SECRET: 'test-secret' };
await test('password check is exact and case-sensitive', async () => {
  assert.equal(await passwordOk(pwEnv, 'unit-test-password'), true);
  assert.equal(await passwordOk(pwEnv, 'Unit-Test-Password'), false);
  assert.equal(await passwordOk({}, 'anything'), false);
});
await test('a signed session cookie works, a tampered or expired one does not', async () => {
  const cookie = (await sessionCookie(pwEnv, true)).split(';')[0];
  const req = (c) => new Request('https://ember.test/api/data', { headers: { cookie: c } });
  assert.equal(await isAdmin(req(cookie), pwEnv), true);
  const [name, val] = cookie.split('=');
  const [exp, sig] = val.split('.');
  assert.equal(await isAdmin(req(`${name}=${exp}.${sig.replace(/.$/, sig.endsWith('0') ? '1' : '0')}`), pwEnv), false, 'tampered signature');
  assert.equal(await isAdmin(req(`${name}=${Date.now() - 1000}.${sig}`), pwEnv), false, 'expired');
  assert.equal(await isAdmin(req(cookie), { ...pwEnv, SESSION_SECRET: 'other' }), false, 'different secret');
  assert.equal(await isAdmin(new Request('https://ember.test/api/data'), pwEnv), false, 'no cookie');
});
await test('DEV_ADMIN only counts on localhost', async () => {
  assert.equal(await isAdmin(new Request('http://localhost:8788/api/data'), { DEV_ADMIN: '1' }), true);
  assert.equal(await isAdmin(new Request('https://ember.casa/api/data'), { DEV_ADMIN: '1' }), false);
});

// ---------- the site password (who may look) ----------
const gateEnv = { SITE_PASSWORD: 'unit-site-password', ADMIN_PASSWORD: 'unit-test-password', SESSION_SECRET: 'test-secret' };
const reqWith = (c) => new Request('https://ember.test/api/data', c ? { headers: { cookie: c } } : {});
await test('with no site password, everyone may look', async () => {
  assert.equal(gateOn({}), false);
  assert.equal(await canView(reqWith(), { ADMIN_PASSWORD: 'x' }), true);
});
await test('with a site password, only people who entered it (or admins) may look', async () => {
  assert.equal(gateOn(gateEnv), true);
  assert.equal(await sitePasswordOk(gateEnv, 'unit-site-password'), true);
  assert.equal(await sitePasswordOk(gateEnv, 'Unit-Site-Password'), false, 'case matters');
  assert.equal(await sitePasswordOk({}, 'anything'), false);
  assert.equal(await canView(reqWith(), gateEnv), false, 'a stranger');
  const pass = (await viewCookie(gateEnv, true)).split(';')[0];
  assert.equal(await canView(reqWith(pass), gateEnv), true, 'someone who entered the password');
  const admin = (await sessionCookie(gateEnv, true)).split(';')[0];
  assert.equal(await canView(reqWith(admin), gateEnv), true, 'an admin');
});
await test('a site-password pass cannot be forged, expired, reused elsewhere, or used as an admin login', async () => {
  const pass = (await viewCookie(gateEnv, true)).split(';')[0];
  const [name, val] = pass.split('=');
  const [exp, sig] = val.split('.');
  assert.equal(await canView(reqWith(`${name}=${exp}.${sig.replace(/.$/, sig.endsWith('0') ? '1' : '0')}`), gateEnv), false, 'tampered');
  assert.equal(await canView(reqWith(`${name}=${Date.now() - 1000}.${sig}`), gateEnv), false, 'expired');
  assert.equal(await canView(reqWith(pass), { ...gateEnv, SESSION_SECRET: 'other' }), false, 'signed with a different secret');
  assert.equal(await isAdmin(reqWith(`ember_sid=${val}`), gateEnv), false, 'a pass is not an admin login');
  const admin = (await sessionCookie(gateEnv, true)).split(';')[0].split('=')[1];
  assert.equal(await canView(reqWith(`${name}=${admin}`), gateEnv), false, 'an admin cookie value is not a pass');
});

// ---------- Cloudflare Access tokens ----------
const b64 = (obj) => Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)).toString('base64url');
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const realFetch = globalThis.fetch;
let certFetches = 0;
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/cdn-cgi/access/certs')) { certFetches++; return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }); }
  return realFetch(url);
};
async function makeToken(over = {}, key = privateKey) {
  const header = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const payload = b64({ aud: ['AUD123'], iss: 'https://ember.cloudflareaccess.com', exp: Math.floor(Date.now() / 1000) + 600, email: 'me@example.com', ...over });
  const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${payload}`))).toString('base64url');
  return `${header}.${payload}.${sig}`;
}
const accessEnv = { ACCESS_TEAM_DOMAIN: 'ember.cloudflareaccess.com', ACCESS_AUD: 'AUD123' };
const withToken = (t, how = 'cookie') => new Request('https://ember.casa/api/data', { headers: how === 'cookie' ? { cookie: `CF_Authorization=${t}` } : { 'cf-access-jwt-assertion': t } });

await test('a valid Cloudflare Access token is accepted (cookie or header)', async () => {
  assert.equal(await accessOk(withToken(await makeToken()), accessEnv), true);
  assert.equal(await accessOk(withToken(await makeToken(), 'header'), accessEnv), true);
  assert.equal(await isAdmin(withToken(await makeToken()), accessEnv), true);
});
await test('Access tokens that are expired, for another app, or forged are refused', async () => {
  assert.equal(await accessOk(withToken(await makeToken({ exp: Math.floor(Date.now() / 1000) - 5 })), accessEnv), false, 'expired');
  assert.equal(await accessOk(withToken(await makeToken({ aud: ['SOMETHING-ELSE'] })), accessEnv), false, 'wrong audience');
  assert.equal(await accessOk(withToken(await makeToken({ iss: 'https://evil.cloudflareaccess.com' })), accessEnv), false, 'wrong issuer');
  const other = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])).privateKey;
  assert.equal(await accessOk(withToken(await makeToken({}, other)), accessEnv), false, 'signed with a different key');
  assert.equal(await accessOk(withToken('not.a.token'), accessEnv), false, 'garbage');
});
await test('Access is ignored unless it is configured, and keys are cached', async () => {
  assert.equal(await accessOk(withToken(await makeToken()), {}), false);
  assert.ok(certFetches <= 2, 'certs fetched ' + certFetches + ' times');
});
globalThis.fetch = realFetch;

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
