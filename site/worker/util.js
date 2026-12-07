// Small helpers shared by the API files.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

export const str = (v, max = 5000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const uuid = () => crypto.randomUUID();

export async function readJson(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return {};
  }
}

// How a cover photo is cropped: the focal point as percentages (0-100) used for CSS background-position,
// and `z`, how far it is zoomed in (1 = fills the frame, up to 3; left out when 1).
export function cropVal(v) {
  if (!v || typeof v !== 'object' || v.x == null || v.y == null) return null; // no crop (not "top-left")
  const x = Number(v.x), y = Number(v.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const clamp = (n) => Math.min(100, Math.max(0, Math.round(n * 10) / 10));
  const z = Math.min(3, Math.max(1, Math.round(Number(v.z) * 100) / 100));
  return Number.isFinite(z) && z > 1 ? { x: clamp(x), y: clamp(y), z } : { x: clamp(x), y: clamp(y) };
}

// How a photo is turned: 0, 90, 180 or 270 degrees clockwise.
export function rotVal(v) {
  const n = Math.round(Number(v) / 90) * 90;
  return Number.isFinite(n) ? ((n % 360) + 360) % 360 : 0;
}

export function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
