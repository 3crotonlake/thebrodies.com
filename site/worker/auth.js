// Who may edit? Anyone can look; only an admin can change things. Three ways to be an admin:
//  1. Cloudflare Access (like thebrodies.com): sign in with an emailed code at /admin; we check Cloudflare's signed token.
//  2. The admin password (set as ADMIN_PASSWORD): a signed cookie, a simple option until Access is set up.
//  3. DEV_ADMIN=1, honoured only on localhost, for local testing.
// If none is configured, nobody can edit (it fails closed).
import { parseCookies, hex } from './util.js';

const enc = new TextEncoder();
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = 'brodies_sid';

export const authModes = (env) => ({
  password: !!env.ADMIN_PASSWORD,
  access: !!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD),
});

// ---------- password + signed session cookie ----------
async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

async function safeEqual(a, b) {
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(String(a))), crypto.subtle.digest('SHA-256', enc.encode(String(b)))]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const sessionSecret = (env) => env.SESSION_SECRET || env.ADMIN_PASSWORD || env.SITE_PASSWORD;

export async function passwordOk(env, given) {
  return !!env.ADMIN_PASSWORD && (await safeEqual(given || '', env.ADMIN_PASSWORD));
}

export async function sessionCookie(env, secure) {
  const exp = Date.now() + SESSION_MS;
  const sig = await hmac(sessionSecret(env), String(exp));
  return `${SESSION_COOKIE}=${exp}.${sig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`;
}

export const clearCookie = (secure) => `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;

async function sessionOk(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const v = parseCookies(request)[SESSION_COOKIE];
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return safeEqual(sig, await hmac(sessionSecret(env), exp));
}

// ---------- the site password (who may LOOK) ----------
// If SITE_PASSWORD is set, nobody sees any trips until they enter it. This is separate from the admin password:
// the site password lets people look, only an admin can edit. (Admins don't need the site password.)
const VIEW_MS = 30 * 24 * 60 * 60 * 1000;
const VIEW_COOKIE = 'brodies_view';

export const gateOn = (env) => !!env.SITE_PASSWORD;

export async function sitePasswordOk(env, given) {
  return !!env.SITE_PASSWORD && (await safeEqual(given || '', env.SITE_PASSWORD));
}

export async function viewCookie(env, secure) {
  const exp = Date.now() + VIEW_MS;
  const sig = await hmac(sessionSecret(env), 'view:' + exp); // signed over a different message than the admin cookie, so one can never pass for the other
  return `${VIEW_COOKIE}=${exp}.${sig}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${VIEW_MS / 1000}${secure ? '; Secure' : ''}`;
}

async function viewOk(request, env) {
  const v = parseCookies(request)[VIEW_COOKIE];
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return safeEqual(sig, await hmac(sessionSecret(env), 'view:' + exp));
}

// May this visitor see the site? Yes if there is no site password, or they entered it, or they are an admin.
export async function canView(request, env) {
  return !gateOn(env) || (await viewOk(request, env)) || (await isAdmin(request, env));
}

// ---------- Cloudflare Access ----------
const certCache = new Map(); // team domain -> { keys, at }
const b64urlToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const b64urlToJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function accessKeys(team) {
  const hit = certCache.get(team);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('Could not load Cloudflare Access keys');
  const keys = (await r.json()).keys || [];
  certCache.set(team, { keys, at: Date.now() });
  return keys;
}

export async function accessOk(request, env) {
  if (!authModes(env).access) return false;
  const token = parseCookies(request).CF_Authorization || request.headers.get('cf-access-jwt-assertion');
  if (!token) return false;
  try {
    const [h, p, s] = token.split('.');
    const header = b64urlToJson(h), payload = b64urlToJson(p);
    const team = env.ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, '').replace(/\/$/, '');
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (header.alg !== 'RS256' || !aud.includes(env.ACCESS_AUD)) return false;
    if (payload.iss !== `https://${team}` || !(payload.exp * 1000 > Date.now())) return false;
    const jwk = (await accessKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(s), enc.encode(`${h}.${p}`));
  } catch {
    return false;
  }
}

export async function isAdmin(request, env) {
  const host = new URL(request.url).hostname;
  if (env.DEV_ADMIN === '1' && (host === 'localhost' || host === '127.0.0.1')) return true;
  return (await accessOk(request, env)) || (await sessionOk(request, env));
}
