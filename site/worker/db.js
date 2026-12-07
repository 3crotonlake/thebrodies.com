// Storage: Cloudflare D1 (a small SQLite database). Each trip is one row holding the trip as JSON
// (its places and photo list live inside it); site settings and the saved map centres are "meta" rows.

import { HttpError } from './util.js';

// The sections of the site. "travel" is the trips-and-map section; "pages" = a grid of cards, each opening its own page
// (e.g. one per year); "long" = one long page with every entry stacked. More can be added from the website.
export const DEFAULT_AREAS = [
  { id: 'travels', title: 'Our Travels', type: 'travel', itemLabel: 'Trip' },
  { id: 'cocktails', title: 'Cocktails', type: 'pages', itemLabel: 'Cocktail' },
  { id: 'books', title: 'My Books', type: 'pages', itemLabel: 'Book' },
];

export const DEFAULT_SITE = {
  title: 'The Brodies',
  tagline: 'Adventures around the world',
  areas: DEFAULT_AREAS,
  groups: [
    { id: 'brodie', name: 'Brodie Family', color: '#2f7f86' },
    { id: 'evan-caroline', name: 'Evan & Caroline', color: '#8b3a2a' },
    { id: 'friends', name: 'With Friends', color: '#c9a84c' },
    { id: 'evan', name: 'Evan', color: '#3a86c8' },
    { id: 'caroline', name: 'Caroline', color: '#d1477a' },
  ],
  // who can be ticked as going on a trip (the map's "Who went" panel filters by these)
  people: [
    { id: 'evan', name: 'Evan' }, { id: 'caroline', name: 'Caroline' }, { id: 'charlotte', name: 'Charlotte' },
    { id: 'sophia', name: 'Sophia' }, { id: 'hunter', name: 'Hunter' }, { id: 'travis', name: 'Travis' },
    { id: 'meghan', name: 'Meghan' }, { id: 'tia', name: 'Tia' }, { id: 'bryan', name: 'Bryan' },
  ],
};

let schemaReady = false;
export async function ensureSchema(env) {
  if (schemaReady) return;
  if (!env.DB) throw new HttpError(500, 'The database isn’t connected yet. Add a D1 binding named DB (see SETUP.md).');
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, sort INTEGER NOT NULL, json TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, json TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, area TEXT NOT NULL, sort INTEGER NOT NULL, json TEXT NOT NULL)'),
  ]);
  schemaReady = true;
}

export async function loadMeta(env, key, fallback) {
  const row = await env.DB.prepare('SELECT json FROM meta WHERE key = ?').bind(key).first();
  return row ? JSON.parse(row.json) : fallback;
}

export async function saveMeta(env, key, value) {
  await env.DB.prepare('INSERT INTO meta (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
    .bind(key, JSON.stringify(value)).run();
}

export async function loadSite(env) {
  const site = await loadMeta(env, 'site', null);
  return site ? { ...DEFAULT_SITE, ...site } : structuredClone(DEFAULT_SITE);
}

export async function loadTrips(env) {
  const { results } = await env.DB.prepare('SELECT json FROM trips ORDER BY sort, id').all();
  return results.map((r) => JSON.parse(r.json));
}

export async function loadTrip(env, id) {
  const row = await env.DB.prepare('SELECT json FROM trips WHERE id = ?').bind(id).first();
  return row ? JSON.parse(row.json) : null;
}

export async function saveTrip(env, trip, sortIfNew = Date.now()) {
  await env.DB.prepare('INSERT INTO trips (id, sort, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
    .bind(trip.id, sortIfNew, JSON.stringify(trip)).run();
}

export async function deleteTrip(env, id) {
  await env.DB.prepare('DELETE FROM trips WHERE id = ?').bind(id).run();
}

// ---------- entries: the pages inside the extra site sections (a year, a project, ...) ----------
export async function loadEntries(env) {
  const { results } = await env.DB.prepare('SELECT json FROM entries ORDER BY sort, id').all();
  return results.map((r) => JSON.parse(r.json));
}

export async function loadEntry(env, id) {
  const row = await env.DB.prepare('SELECT json FROM entries WHERE id = ?').bind(id).first();
  return row ? JSON.parse(row.json) : null;
}

export async function saveEntry(env, entry, sortIfNew = Date.now()) {
  await env.DB.prepare('INSERT INTO entries (id, area, sort, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET area = excluded.area, json = excluded.json')
    .bind(entry.id, entry.area, sortIfNew, JSON.stringify(entry)).run();
}

export async function deleteEntry(env, id) {
  await env.DB.prepare('DELETE FROM entries WHERE id = ?').bind(id).run();
}

export async function setEntryOrder(env, ids) {
  await env.DB.batch(ids.map((id, i) => env.DB.prepare('UPDATE entries SET sort = ? WHERE id = ?').bind(i + 1, id)));
}
