// "Movies & Shows": Evan and Caroline's watchlist, read from their Google Sheet (published as CSV, the address is
// WATCHLIST_CSV in wrangler.toml). The sheet stays the place to edit (they use it through the AppSheet app); the site
// only reads it. Posters come from TMDB (The Movie Database) when the TMDB_TOKEN secret is set; each title is looked
// up once and remembered in the database.
//
// Sheet columns: Seen, Title, Type (Movie/Series), Genre, # Seasons, Seasons seen, Year, Where to watch, RT %, IMDb,
//                Who wants it, Rating (★★★★★), Notes
import { json, str, sleep } from './util.js';
import { loadMeta, saveMeta } from './db.js';

const CACHE_SECONDS = 300; // the site checks the sheet at most every 5 minutes

// ---------- CSV ----------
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

const num = (v) => { const n = parseFloat(String(v || '').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : 0; };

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

// ---------- posters (TMDB) ----------
const posterKey = (it) => `${it.kind}|${it.title.toLowerCase()}|${it.year || ''}`;

async function tmdbFind(env, it) {
  const kind = it.kind === 'series' ? 'tv' : 'movie';
  const yearParam = it.kind === 'series' ? 'first_air_date_year' : 'primary_release_year';
  const search = async (withYear) => {
    const u = new URL(`https://api.themoviedb.org/3/search/${kind}`);
    u.searchParams.set('query', it.title);
    if (withYear && it.year) u.searchParams.set(yearParam, String(it.year));
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + env.TMDB_TOKEN, Accept: 'application/json' } });
    if (!r.ok) throw new Error('TMDB ' + r.status);
    return ((await r.json()).results || [])[0] || null;
  };
  const hit = (await search(true)) || (it.year ? await search(false) : null);
  return hit ? { p: hit.poster_path || '', o: str(hit.overview, 400), id: hit.id, k: kind } : { p: '', o: '', id: null, k: kind };
}

async function fillPosters(env, items, posters, max) {
  let n = 0, changed = false;
  for (const it of items) {
    if (n >= max) break;
    const k = posterKey(it);
    if (posters[k]) continue;
    try { posters[k] = await tmdbFind(env, it); changed = true; } catch { break; } // TMDB down or the key is wrong: try again later
    n++;
    await sleep(60);
  }
  return changed;
}

// ---------- GET /api/watchlist ----------
export async function getWatchlist(request, env, ctx) {
  if (!env.WATCHLIST_CSV) return json({ items: [], ready: false });
  // the sheet, cached for a few minutes
  const cache = caches.default;
  const cacheKey = new Request('https://cache.thebrodies.local/watchlist.csv');
  let csv = null;
  const hit = await cache.match(cacheKey);
  if (hit) csv = await hit.text();
  else {
    const r = await fetch(env.WATCHLIST_CSV, { redirect: 'follow' });
    if (!r.ok) return json({ items: [], ready: false, error: 'Couldn’t read the Google Sheet (' + r.status + ').' }, 502);
    csv = await r.text();
    ctx && ctx.waitUntil && ctx.waitUntil(cache.put(cacheKey, new Response(csv, { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } })));
  }
  const items = rowsToItems(parseCsv(csv));
  let posters = await loadMeta(env, 'posters', {});
  if (env.TMDB_TOKEN) {
    if (await fillPosters(env, items, posters, 15)) await saveMeta(env, 'posters', posters);
    if (items.some((it) => !posters[posterKey(it)]) && ctx && ctx.waitUntil) {
      ctx.waitUntil((async () => { const p = await loadMeta(env, 'posters', {}); if (await fillPosters(env, items, p, 60)) await saveMeta(env, 'posters', p); })());
    }
  }
  for (const it of items) {
    const p = posters[posterKey(it)];
    if (p) { it.poster = p.p ? `https://image.tmdb.org/t/p/w342${p.p}` : ''; it.overview = p.o || ''; it.tmdb = p.id ? `https://www.themoviedb.org/${p.k}/${p.id}` : ''; }
  }
  return json({ items, ready: true, posters: !!env.TMDB_TOKEN }, 200, { 'Cache-Control': 'public, max-age=60' });
}
