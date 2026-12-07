// Place search, "which country is this?" and the middle of a country / state / city, all from OpenStreetMap (free).
import { str, sleep } from './util.js';

const OSM = 'https://nominatim.openstreetmap.org';
const HEADERS = { 'User-Agent': 'BrodiesTravelBlog/2.0 (thebrodies.com family travel blog)' };

async function osmJson(url, ms = 7000) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('OpenStreetMap said ' + r.status);
  return r.json();
}
const enc = encodeURIComponent;

// ---------- names ----------
const COUNTRY_ALIASES = {
  usa: 'United States', us: 'United States', 'u.s.': 'United States', 'u.s.a.': 'United States', america: 'United States', 'united states of america': 'United States',
  uk: 'United Kingdom', 'u.k.': 'United Kingdom', 'great britain': 'United Kingdom', britain: 'United Kingdom',
  england: 'United Kingdom', scotland: 'United Kingdom', wales: 'United Kingdom', 'northern ireland': 'United Kingdom',
};
export const normCountry = (v) => { const t = str(v, 80); return COUNTRY_ALIASES[t.toLowerCase()] || t; };

// Where a trip went: a list of { country, state?, city? }. A state only applies to the United States; a city can go with any country.
export function cleanDestinations(list) {
  const out = [], seen = new Set();
  for (const d of (Array.isArray(list) ? list : []).slice(0, 30)) {
    const country = normCountry(d && d.country);
    if (!country) continue;
    const state = country === 'United States' ? str(d && d.state, 80) : '';
    const city = str(d && d.city, 80);
    const key = (country + '|' + state + '|' + city).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ country, ...(state ? { state } : {}), ...(city ? { city } : {}) });
  }
  // a more specific place replaces the broader one: Reykjavik instead of plain Iceland, Colorado instead of plain United States
  return out.filter((d) => !out.some((e) => e !== d && e.country === d.country && (
    (!d.state && !d.city && (e.state || e.city)) || (d.state && !d.city && e.city && e.state === d.state))));
}

export const centerKey = (d) => (d.city ? [d.country, d.state || '', d.city].join('|') : d.state ? d.country + '|' + d.state : d.country);

// ---------- map centres (remembered in the database so each is looked up once) ----------
const searchOne = async (params) => {
  const hit = (await osmJson(`${OSM}/search?format=json&limit=1&accept-language=en&${params}`, 6000))[0];
  return hit && Number.isFinite(Number(hit.lat)) && Number.isFinite(Number(hit.lon)) ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
};

export async function fetchCenter(d) {
  try {
    if (d.city) {
      return (await searchOne('city=' + enc(d.city) + (d.state ? '&state=' + enc(d.state) : '') + '&country=' + enc(d.country)))
        || (await searchOne('q=' + enc([d.city, d.state, d.country].filter(Boolean).join(', '))));
    }
    if (d.state) return (await searchOne('featuretype=state&state=' + enc(d.state) + '&country=' + enc(d.country))) || (await searchOne('q=' + enc(d.state + ', ' + d.country)));
    return await searchOne('featuretype=country&q=' + enc(d.country));
  } catch {
    return null; // offline or rate-limited: tried again next time the trip is saved
  }
}

// Use the exact position the search / map click gave us, so no extra lookup is needed.
export function learnCenters(centers, list) {
  let changed = false;
  for (const raw of (Array.isArray(list) ? list : []).slice(0, 30)) {
    const d = cleanDestinations([raw])[0];
    const lat = Number(raw && raw.lat), lng = Number(raw && raw.lng);
    if (d && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !centers[centerKey(d)]) {
      centers[centerKey(d)] = { lat, lng };
      changed = true;
    }
  }
  return changed;
}

// ---------- which country (and US state) is a pin in? ----------
export async function lookupCountry(lat, lng) {
  try {
    const j = await osmJson(`${OSM}/reverse?format=json&zoom=5&addressdetails=1&accept-language=en&lat=${lat}&lon=${lng}`, 4000);
    const country = normCountry(j.address && j.address.country);
    return { country, state: country === 'United States' ? str(j.address && j.address.state, 80) : '' };
  } catch {
    return { country: '', state: '' };
  }
}

// ---------- picking places ----------
export async function placeSearch(q) {
  const list = await osmJson(`${OSM}/search?format=json&limit=6&accept-language=en&q=${enc(q)}`);
  return list.map((x) => ({ name: x.display_name, lat: Number(x.lat), lng: Number(x.lon) }));
}

const CITY_TYPES = ['city', 'town', 'village', 'municipality', 'hamlet', 'borough', 'suburb', 'city_district'];
function destFromResult(it) {
  const a = it.address || {};
  const country = normCountry(a.country);
  if (!country) return null;
  const kind = it.addresstype || it.type;
  const us = country === 'United States';
  if (kind === 'country') return { country };
  if (kind === 'state') return us ? { country, state: str(a.state || it.name, 80) } : { country }; // regions outside the US count as the country
  const state = us && a.state ? str(a.state, 80) : '';
  const city = str(a.city || a.town || a.village || a.municipality || a.hamlet || a.borough || a.suburb || (CITY_TYPES.includes(kind) ? it.name : ''), 80);
  if (city) return { country, ...(state ? { state } : {}), city };
  return state ? { country, state } : { country };
}
const levelOf = (d) => (d.city ? 'city' : d.state ? 'state' : 'country');

// Any place becomes a destination: a country, a US state, or the city it is in. The pin goes where you picked.
export async function destSearch(q) {
  const out = [], seen = new Set();
  for (const it of await osmJson(`${OSM}/search?format=json&limit=12&addressdetails=1&accept-language=en&q=${enc(q)}`)) {
    const d = destFromResult(it);
    const lat = Number(it.lat), lng = Number(it.lon);
    if (!d || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const k = centerKey(d);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...d, lat, lng, level: levelOf(d), title: str(it.name, 120) });
  }
  return out.slice(0, 8);
}

// A click on the map: which city / state / country is that? (null in open ocean)
export async function destFrom(lat, lng) {
  const d = destFromResult(await osmJson(`${OSM}/reverse?format=json&zoom=10&addressdetails=1&accept-language=en&lat=${lat}&lon=${lng}`, 6000));
  return d ? { ...d, lat, lng, level: levelOf(d) } : null;
}

export { sleep };
