// "Movies & Shows": Evan and Caroline's watchlist. It lives in the site's database (meta 'watchlist') and is edited
// on the site. The first time it's needed it is copied once from their old Google Sheet (WATCHLIST_CSV, published as
// CSV); after that the sheet is no longer read. Posters, genres and the TMDB score come from TMDB (The Movie Database)
// when the TMDB_TOKEN secret is set.
//
// Old sheet columns: Seen, Title, Type (Movie/Series), Genre, # Seasons, Seasons seen, Year, Where to watch, RT %, IMDb,
//                    Who wants it, Rating (★★★★★), Notes
import { HttpError, json, readJson, str, sleep, uuid } from './util.js';
import { loadMeta, saveMeta } from './db.js';

// ---------- CSV (the one-time copy from the sheet) ----------
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : 0; };

export function rowsToItems(rows) {
  const head = (rows[0] || []).map((h) => h.trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const at = { seen: col('seen', 'watched'), title: col('title'), type: col('type'), genre: col('genre'), seasons: col('# seasons', 'seasons'),
    seasonsSeen: col('seasons seen'), year: col('year'), where: col('where to watch', 'where'), rt: col('rt %', 'rt', 'rotten tomatoes'),
    imdb: col('imdb'), who: col('who wants it', 'who'), rating: col('rating'), notes: col('notes') };
  const get = (r, k) => (at[k] >= 0 ? str(r[at[k]], 600) : '');
  const out = [];
  for (const r of rows.slice(1)) {
    const title = get(r, 'title');
    if (!title) continue;
    const series = /series|show|tv/i.test(get(r, 'type'));
    out.push({
      title, kind: series ? 'series' : 'movie', seen: /^(true|yes|y|x|✓|1)$/i.test(get(r, 'seen')),
      genre: get(r, 'genre'), year: Math.round(num(get(r, 'year'))) || null,
      seasons: Math.round(num(get(r, 'seasons'))) || null, seasonsSeen: Math.round(num(get(r, 'seasonsSeen'))) || 0,
      where: get(r, 'where'), rt: Math.round(num(get(r, 'rt'))) || null, imdb: num(get(r, 'imdb')) || null,
      who: get(r, 'who'), stars: (get(r, 'rating').match(/★/g) || []).length || Math.min(5, Math.round(num(get(r, 'rating')))) || 0,
      notes: get(r, 'notes'),
    });
  }
  return out;
}

// ---------- TMDB ----------
const GENRES = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama', 10751: 'Family',
  14: 'Fantasy', 36: 'History', 27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Science Fiction',
  10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western', 10759: 'Action', 10762: 'Kids', 10763: 'News',
  10764: 'Reality', 10765: 'Sci-Fi & Fantasy', 10766: 'Soap', 10767: 'Talk', 10768: 'War & Politics',
};
const genreOf = (ids) => (ids || []).map((g) => GENRES[g.id ?? g]).filter(Boolean)[0] || '';
const yearOf = (d) => Math.round(num(String(d || '').slice(0, 4))) || null;
const posterUrl = (p, size = 'w342') => (p ? `https://image.tmdb.org/t/p/${size}${p}` : '');

async function tmdb(env, path, params = {}) {
  if (!env.TMDB_TOKEN) throw new HttpError(503, 'Title lookup isn’t set up (the TMDB_TOKEN secret is missing).');
  const u = new URL('https://api.themoviedb.org/3' + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, String(v));
  const r = await fetch(u, { headers: { Authorization: 'Bearer ' + env.TMDB_TOKEN, Accept: 'application/json' } });
  if (!r.ok) throw new HttpError(502, 'Title lookup is unavailable right now (TMDB ' + r.status + ').');
  return r.json();
}

// a TMDB search hit or details -> the fields we keep
function fromTmdb(h, kind) {
  const tv = kind === 'series';
  return {
    tmdbId: h.id, kind, title: h.title || h.name || '', year: yearOf(tv ? h.first_air_date : h.release_date),
    genre: genreOf(h.genres || h.genre_ids), posterPath: h.poster_path || '', overview: str(h.overview, 600),
    score: h.vote_count ? Math.round(h.vote_average * 10) / 10 : null,
  };
}

// best match for a title from the old sheet (year first, then without it)
async function tmdbFind(env, it) {
  const tv = it.kind === 'series';
  const search = (withYear) => tmdb(env, `/search/${tv ? 'tv' : 'movie'}`, { query: it.title, [tv ? 'first_air_date_year' : 'primary_release_year']: withYear ? it.year : '' });
  let hit = ((await search(true)).results || [])[0];
  if (!hit && it.year) hit = ((await search(false)).results || [])[0];
  return hit ? fromTmdb(hit, it.kind) : null;
}

// fill posters (and a missing genre / score) for titles not looked up yet
async function fillPosters(env, items, max) {
  let n = 0, changed = false;
  for (const it of items) {
    if (n >= max) break;
    if (it.looked) continue;
    try {
      const f = await tmdbFind(env, it);
      if (f) {
        it.tmdbId = f.tmdbId; it.posterPath = f.posterPath; it.overview = f.overview;
        if (!it.genre) it.genre = f.genre;
        if (it.score == null) it.score = f.score;
      }
      it.looked = true; changed = true;
    } catch { break; } // TMDB down or the key is wrong: try again later
    n++;
    await sleep(60);
  }
  return changed;
}

// ---------- the stored list ----------
const POSTER_FIELDS = ['tmdbId', 'posterPath', 'overview', 'genre', 'score', 'looked'];

async function loadList(env) {
  const saved = await loadMeta(env, 'watchlist', null);
  if (saved && !saved.seenYearsFilled) { // once: everything already marked seen before "year seen" existed counts as 2026
    for (const it of saved.items) if (it.seen && !it.seenYear) it.seenYear = 2026;
    saved.seenYearsFilled = true;
    await saveMeta(env, 'watchlist', saved);
  }
  if (saved) return saved;
  // first time: copy the old Google Sheet once (keeping any posters already found for it)
  let items = [];
  if (env.WATCHLIST_CSV) {
    const r = await fetch(env.WATCHLIST_CSV, { redirect: 'follow' });
    if (!r.ok) throw new HttpError(502, 'Couldn’t read the Google Sheet to copy it (' + r.status + ').');
    const old = await loadMeta(env, 'posters', {});
    const now = Date.now();
    items = rowsToItems(parseCsv(await r.text())).map((it, i) => {
      const p = old[`${it.kind}|${it.title.toLowerCase()}|${it.year || ''}`];
      return { id: uuid(), ...it, score: null, added: now - i, ...(p ? { tmdbId: p.id, posterPath: p.p || '', overview: p.o || '', looked: true } : { looked: false }) };
    });
  }
  const list = { items, copiedFromSheet: !!env.WATCHLIST_CSV };
  await saveMeta(env, 'watchlist', list);
  return list;
}

const publicItem = (it) => ({
  ...it, poster: posterUrl(it.posterPath),
  tmdb: it.tmdbId ? `https://www.themoviedb.org/${it.kind === 'series' ? 'tv' : 'movie'}/${it.tmdbId}` : '',
});

// GET /api/watchlist (everyone)
export async function getWatchlist(request, env, ctx) {
  const list = await loadList(env);
  if (env.TMDB_TOKEN && list.items.some((it) => !it.looked)) {
    if (await fillPosters(env, list.items, 12)) await saveMeta(env, 'watchlist', list);
    if (list.items.some((it) => !it.looked) && ctx && ctx.waitUntil) {
      ctx.waitUntil((async () => {
        const l = await loadMeta(env, 'watchlist', null);
        if (!l || !(await fillPosters(env, l.items, 60))) return;
        const cur = await loadMeta(env, 'watchlist', null); // keep any edit made meanwhile; only add what was looked up
        const byId = new Map(l.items.map((it) => [it.id, it]));
        for (const it of cur.items) { const f = byId.get(it.id); if (f && f.looked && !it.looked) for (const k of POSTER_FIELDS) it[k] = f[k]; }
        await saveMeta(env, 'watchlist', cur);
      })());
    }
  }
  return json({ items: list.items.map(publicItem), ready: true, posters: !!env.TMDB_TOKEN }, 200, { 'Cache-Control': 'no-store' });
}

// clean what the edit form sends
function cleanItem(b, old = {}) {
  const pick = (k, f) => (k in b ? f(b[k]) : old[k]);
  const int = (v, lo, hi) => { const n = Math.round(num(v)); return n >= lo && n <= hi ? n : null; };
  const it = {
    ...old,
    title: pick('title', (v) => str(v, 200)),
    kind: pick('kind', (v) => (v === 'series' ? 'series' : 'movie')),
    seen: pick('seen', (v) => !!v),
    genre: pick('genre', (v) => str(v, 60)),
    year: pick('year', (v) => int(v, 1880, 2100)),
    seasons: pick('seasons', (v) => int(v, 1, 200)),
    seasonsSeen: pick('seasonsSeen', (v) => int(v, 0, 200) || 0),
    seenYear: pick('seenYear', (v) => int(v, 1900, 2100)),
    where: pick('where', (v) => str(v, 80)),
    rt: pick('rt', (v) => int(v, 0, 100)),
    imdb: pick('imdb', (v) => { const n = num(v); return n > 0 && n <= 10 ? Math.round(n * 10) / 10 : null; }),
    score: pick('score', (v) => { const n = num(v); return n > 0 && n <= 10 ? Math.round(n * 10) / 10 : null; }),
    who: pick('who', (v) => str(v, 80)),
    stars: pick('stars', (v) => int(v, 0, 5) || 0),
    notes: pick('notes', (v) => str(v, 1000)),
    tmdbId: pick('tmdbId', (v) => int(v, 1, 1e9)),
    posterPath: pick('posterPath', (v) => (/^\/[\w.-]+$/.test(String(v || '')) ? String(v) : '')),
    overview: pick('overview', (v) => str(v, 600)),
  };
  if (!it.title) throw new HttpError(400, 'Please give a title.');
  if (!it.seen) it.seenYear = null; // back to Want to see
  else if (!it.seenYear) it.seenYear = new Date(Date.now() - 5 * 3600e3).getUTCFullYear(); // just marked seen: this year (New York time)
  it.looked = !!(it.tmdbId || it.posterPath) || (old.looked && it.title === old.title && it.year === old.year);
  return it;
}

// /api/watchlist/... for the logged-in editors
export async function watchlistAdmin(request, env, url, seg) {
  const method = request.method;
  if (method === 'GET' && seg[1] === 'search') {
    const q = str(url.searchParams.get('q'), 120);
    if (!q) return json([]);
    const d = await tmdb(env, '/search/multi', { query: q, include_adult: 'false' });
    return json((d.results || []).filter((h) => h.media_type === 'movie' || h.media_type === 'tv').slice(0, 8)
      .map((h) => { const f = fromTmdb(h, h.media_type === 'tv' ? 'series' : 'movie'); return { ...f, poster: posterUrl(f.posterPath, 'w154') }; }));
  }
  if (method === 'GET' && seg[1] === 'details') {
    const kind = url.searchParams.get('kind') === 'series' ? 'series' : 'movie', id = Math.round(num(url.searchParams.get('id')));
    if (!id) throw new HttpError(400, 'Bad title.');
    const d = await tmdb(env, `/${kind === 'series' ? 'tv' : 'movie'}/${id}`, { append_to_response: 'watch/providers' });
    const us = (d['watch/providers'] && d['watch/providers'].results && d['watch/providers'].results.US) || {};
    const where = ((us.flatrate || us.free || us.ads || [])[0] || {}).provider_name || '';
    return json({ ...fromTmdb(d, kind), seasons: kind === 'series' ? d.number_of_seasons || null : null, where, poster: posterUrl(d.poster_path) });
  }
  const list = await loadList(env);
  const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(request);
  if (method === 'POST' && !seg[1]) {
    const it = { id: uuid(), added: Date.now(), ...cleanItem(body) };
    list.items.unshift(it);
    await saveMeta(env, 'watchlist', list);
    return json(publicItem(it));
  }
  const i = list.items.findIndex((x) => x.id === seg[1]);
  if (i < 0 || seg[2]) throw new HttpError(404, 'Title not found.');
  if (method === 'PUT') {
    list.items[i] = cleanItem(body, list.items[i]);
    await saveMeta(env, 'watchlist', list);
    return json(publicItem(list.items[i]));
  }
  if (method === 'DELETE') {
    list.items.splice(i, 1);
    await saveMeta(env, 'watchlist', list);
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found.');
}
