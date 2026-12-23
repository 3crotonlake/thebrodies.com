// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = { site: {}, trips: [], admin: false };
let map = null;

async function api(url, { json, form, method } = {}) {
  const opts = { method: method || (json || form ? 'POST' : 'GET'), credentials: 'same-origin' };
  if (json !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(json); }
  if (form) opts.body = form;
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong.');
  return d;
}

// Windows often doesn't label .heic as an image, so list the extensions or the file picker hides iPhone photos
// On a phone, listing file extensions next to image/* can make the picker hide videos, so phones get just the two kinds (they handle HEIC themselves).
const PHOTO_ACCEPT = window.matchMedia && matchMedia('(pointer: coarse)').matches ? 'image/*,video/*' : 'image/*,video/*,.heic,.heif,.HEIC,.HEIF,.mov,.mp4,.m4v';
const isVideoFile = (f) => /^video\//.test(f.type) || /\.(mov|mp4|m4v|webm)$/i.test(f.name);

let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function fmtDate(s, opts = { year: 'numeric', month: 'short', day: 'numeric' }) {
  if (!s) return '';
  const d = new Date(s + 'T00:00:00');
  return isNaN(d) ? '' : d.toLocaleDateString(undefined, opts);
}
function fmtRange(a, b) {
  if (a && b && a !== b) return `${fmtDate(a)} – ${fmtDate(b)}`;
  return fmtDate(a || b);
}
// "Sep 25 – Nov 1" for trips under a year heading (keeps the year only if the trip crosses into another one)
function fmtRangeNoYear(a, b) {
  if (a && b && a.slice(0, 4) !== b.slice(0, 4)) return fmtRange(a, b);
  const o = { month: 'short', day: 'numeric' };
  return a && b && a !== b ? `${fmtDate(a, o)} – ${fmtDate(b, o)}` : fmtDate(a || b, o);
}
const posCss = (c) => (c ? `${c.x}% ${c.y}%` : 'center'); // saved crop -> CSS background-position
// a card picture that can be zoomed in (class zcov): the picture, where it is cropped and how far it is zoomed
const zcov = (p, crop) => `--img:url('${cdn(p, `f_auto,q_auto,${crop && crop.z > 1.6 ? 'w_1200' : 'w_640'},c_limit`)}');--pos:${posCss(crop)};--z:${(crop && crop.z) || 1}`;
// Photos live in Cloudflare R2 at /images/... (publicId is the file's key). With resizing on (state.resize), Cloudflare
// shrinks each picture to the size it is shown at (/cdn-cgi/image/...) and turns iPhone HEIC photos into something every
// browser can show. A video is stored like a photo (flagged `video`): everywhere a photo is drawn it shows the video's
// first frame (/cdn-cgi/media/...), and the big view plays it.
const keyPath = (p) => '/' + String(p.publicId || '').split('/').map(encodeURIComponent).join('/');
const cdn = (p, t) => {
  if (!p || !p.publicId) return '';
  const w = Number(((t || '').match(/w_(\d+)/) || [])[1]) || 1600;
  if (p.video) return state.resize ? `/cdn-cgi/media/mode=frame,time=1s,width=${Math.min(w, 1280)}${keyPath(p)}` : '';
  if (!state.resize) return keyPath(p);
  return `/cdn-cgi/image/width=${w},quality=82,format=auto,fit=scale-down${p.rotate ? `,rotate=${p.rotate}` : ''}${keyPath(p)}`;
};
const videoUrl = (p) => keyPath(p);
const photoUrl = (p) => cdn(p, 'f_auto,q_auto,w_2000,c_limit');
const thumbUrl = (p) => cdn(p, 'f_auto,q_auto,w_640,c_limit');
const coverOf = (t) => t.photos.find((p) => p.id === t.coverPhotoId) || t.photos[0];
// a place's cover: the one you picked, else its first photo
const placeCover = (t, pl) => t.photos.find((p) => p.id === pl.coverPhotoId) || t.photos.find((p) => p.placeId === pl.id);
const baseOf = (o) => (o.area ? '/api/entries/' : '/api/trips/') + o.id; // an entry has an `area`, a trip doesn't
const sortedTrips = () => [...state.trips].sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
const onMap = (p) => p.onMap !== false; // tiles like "More Photos" can be left off the map
const sortedPlaces = (t) => t.manualOrder ? [...t.places] : [...t.places].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));

async function refresh() {
  const r = await fetch('/api/data', { credentials: 'same-origin' });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && d.locked) { // a private site: nothing to show until the password is entered
    state.locked = true; state.admin = false;
    Object.assign(state, { trips: [], site: d.site, auth: d.auth, loginEnabled: true });
  } else if (!r.ok) {
    throw new Error(d.error || 'Something went wrong.');
  } else {
    state.locked = false;
    Object.assign(state, d);
  }
  document.title = state.site.title;
  $('#brand').textContent = state.site.title;
  renderNav();
  $('#adminBar').innerHTML = state.admin ? '<span class="meta">Editing mode</span> <button type="button" class="small" id="importOld" title="Bring trips and cocktails over from the old thebrodies.com">Import from old site</button>' : '';
  const imp = $('#importOld'); if (imp) imp.onclick = importOldModal;
  $('#loginBtn').hidden = !state.loginEnabled;
  $('#loginBtn').textContent = state.admin ? 'Log out' : 'Admin login';
  $('#footText').textContent = `© ${new Date().getFullYear()} ${state.site.title}`;
}

// ---------- modal + lightbox ----------
function modal(html) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  ov.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  const first = ov.querySelector('input, textarea'); if (first) first.focus();
  return { el: ov.firstElementChild, close };
}

const rotateHooks = []; // each gallery adds one while a page is shown; route() empties the list
function lightbox(photos, start, trip) {
  let i = start;
  const ov = document.createElement('div');
  ov.className = 'lightbox';
  document.body.appendChild(ov);
  let turned = false;
  const close = () => { ov.remove(); document.removeEventListener('keydown', key); if (turned) route(); }; // redraw the page behind if a photo was turned
  function key(e) {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowRight') go(1);
    if (e.key === 'ArrowLeft') go(-1);
  }
  function go(d) { const n = i + d; if (n < 0 || n >= photos.length) return; i = n; draw(); } // stops at the first and last photo
  function draw() {
    const p = photos[i];
    const pl = trip.places && trip.places.find((x) => x.id === p.placeId);
    ov.innerHTML = `
      <button class="x" data-a="close">✕ Close</button>
      ${i > 0 ? '<button class="nav prev" data-a="prev">‹</button>' : ''}${i < photos.length - 1 ? '<button class="nav next" data-a="next">›</button>' : ''}
      ${photos.length > 1 ? `<div class="lbcount">${i + 1} of ${photos.length}</div>` : ''}
      ${p.video ? `<video src="${videoUrl(p)}" poster="${photoUrl(p)}" controls autoplay playsinline></video>` : `<img src="${thumbUrl(p)}" alt="${esc(p.caption)}">`}
      <div class="cap">${esc(p.caption)}</div>
      ${state.admin ? `<div class="lbtools">
        <button data-a="cap">Edit caption</button>
        ${p.video ? '' : '<button data-a="rot" title="Turn this photo a quarter turn clockwise">⟳ Rotate</button>'}
        <button data-a="cover">${trip.coverPhotoId === p.id ? (trip.area ? '✓ Cover' : '✓ Trip cover') : (trip.area ? 'Use as cover' : 'Use as trip cover')}</button>
        ${pl ? `<button data-a="pcover">${pl.coverPhotoId === p.id ? `✓ Cover of ${esc(pl.name)}` : `Use as cover of ${esc(pl.name)}`}</button>` : ''}
        <button data-a="del">Delete ${p.video ? 'video' : 'photo'}</button></div>` : ''}`;
    // a small copy shows at once (sized like the big one so nothing jumps), then the big one replaces it when it has loaded
    const img = ov.querySelector('img');
    if (img) {
      const [nw, nh] = photoDims(p), fit = nw && nh ? Math.min(innerWidth * 0.94 / nw, innerHeight * 0.76 / nh) : 0;
      if (fit) { img.style.width = Math.round(nw * fit) + 'px'; img.style.height = Math.round(nh * fit) + 'px'; }
      const big = new Image();
      big.onload = () => { if (photos[i] === p && img.isConnected) img.src = big.src; };
      big.src = photoUrl(p);
    }
    for (const d of [1, -1]) { const nb = photos[i + d]; if (nb && nb !== p && !nb.video) new Image().src = photoUrl(nb); } // the next and previous photos load while you look at this one
  }
  // on a phone: swipe left or right to go to the next or previous photo
  let tx = null, ty = 0, swipedAt = 0;
  ov.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('video, .lbtools')) { tx = null; return; }
    tx = e.touches[0].clientX; ty = e.touches[0].clientY;
  }, { passive: true });
  ov.addEventListener('touchend', (e) => {
    if (tx === null) return;
    const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
    tx = null;
    if (photos.length > 1 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) { swipedAt = Date.now(); go(dx < 0 ? 1 : -1); }
  }, { passive: true });
  ov.addEventListener('click', async (e) => {
    if (Date.now() - swipedAt < 500) return; // the tap a swipe can leave behind shouldn't close the viewer
    const a = e.target.dataset?.a;
    if (e.target === ov || a === 'close') return close();
    if (a === 'prev') return go(-1);
    if (a === 'next') return go(1);
    const p = photos[i];
    try {
      if (a === 'rot') {
        const next = ((p.rotate || 0) + 90) % 360;
        await api(`${baseOf(trip)}/photos/${p.id}`, { json: { rotate: next }, method: 'PUT' });
        p.rotate = next; draw();
        if (!rotateHooks.some((h) => h(p))) turned = true; // no tile to reshape: just redraw the page when closed
      } else if (a === 'cap') {
        const c = prompt('Caption for this photo:', p.caption);
        if (c === null) return;
        await api(`${baseOf(trip)}/photos/${p.id}`, { json: { caption: c }, method: 'PUT' });
        p.caption = c.trim(); draw();
      } else if (a === 'cover') {
        await api(baseOf(trip), { json: { coverPhotoId: p.id }, method: 'PUT' });
        trip.coverPhotoId = p.id; draw(); toast('Cover updated');
      } else if (a === 'pcover') {
        const pl = trip.places.find((x) => x.id === p.placeId);
        await api(`/api/trips/${trip.id}/places/${pl.id}/cover`, { json: { photoId: p.id }, method: 'PUT' });
        pl.coverPhotoId = p.id; draw(); toast('Place cover updated');
      } else if (a === 'del') {
        if (!confirm('Delete this photo for good?')) return;
        await api(`${baseOf(trip)}/photos/${p.id}`, { method: 'DELETE' });
        close(); await refresh(); route();
      }
    } catch (err) { toast(err.message); }
  });
  document.addEventListener('keydown', key);
  draw();
}

// ---------- maps ----------
function newMap(el) {
  if (map) { map.remove(); map = null; }
  map = L.map(el, { scrollWheelZoom: false, zoomSnap: 0.25, minZoom: 1.5 });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  return map;
}
// a small "reset view" button under the zoom buttons: puts the map back the way it first loaded
function addResetControl(m, reset) {
  const c = L.control({ position: 'topleft' });
  c.onAdd = () => {
    const d = L.DomUtil.create('div', 'leaflet-bar');
    const a = L.DomUtil.create('a', 'reset-btn', d);
    a.href = '#'; a.title = 'Reset map view'; a.setAttribute('role', 'button'); a.setAttribute('aria-label', 'Reset map view');
    a.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>';
    L.DomEvent.on(a, 'click', (e) => { L.DomEvent.preventDefault(e); L.DomEvent.stopPropagation(e); reset(); });
    return d;
  };
  c.addTo(m);
}
const pinIcon = (color = '#c4552d') => L.divIcon({ className: '', html: `<div class="pin" style="background:${color}"></div>`, iconSize: [15, 15], iconAnchor: [8, 18], popupAnchor: [0, -16] }); // small teardrop; the tip sits on the spot
// Where a trip went: [{country, state?, city?}] (state only for the United States). Older trips fall back to where their places are.
// A more specific place wins on the same trip: Reykjavik replaces plain Iceland, Colorado replaces plain United States.
function pinDests(t) {
  const all = tripDests(t);
  return all.filter((d) => !all.some((e) => e !== d && e.country === d.country && (
    (!d.state && !d.city && (e.state || e.city)) || (d.state && !d.city && e.city && e.state === d.state))));
}
const destKey = (d) => (d.city ? [d.country, d.state || '', d.city].join('|') : d.state ? d.country + '|' + d.state : d.country);
function tripDests(t) {
  if (Array.isArray(t.destinations)) return t.destinations;
  const seen = new Map();
  for (const p of t.places) if (p.country) { const d = p.state ? { country: p.country, state: p.state } : { country: p.country }; seen.set(destKey(d), d); }
  return [...seen.values()];
}

// pin colors come from the trip's group (Brodie Family, Evan & Caroline, …); trips with no group are gray
const NO_GROUP = { id: '', name: 'Not assigned', color: '#8a8479' };
const groupOf = (t) => (state.groups || []).find((g) => g.id === t.group) || NO_GROUP;
const groupColor = () => '#c4552d'; // one pin color now; who went is shown in the map's "Who went" panel
const peopleOf = (t) => (t.people || []).map((id) => (state.people || []).find((p) => p.id === id)).filter(Boolean);
const tripYear = (t) => (t.startDate || t.endDate || '').slice(0, 4) || 'Undated';

// ---------- home ----------
// a trip that hasn't started yet is a plan: listed under "Coming up", gray pin, not counted in the totals
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const isPlanned = (t) => !!t.startDate && t.startDate > todayStr();
function yearGroups(trips) {
  const g = new Map();
  for (const t of trips) {
    const y = isPlanned(t) ? 'Coming up' : tripYear(t);
    if (!g.has(y)) g.set(y, []);
    g.get(y).push(t);
  }
  const rank = (y) => (y === 'Coming up' ? '9999' : y === 'Undated' ? '0000' : y); // plans first, undated trips last
  return [...g.entries()].sort((a, b) => rank(b[0]).localeCompare(rank(a[0])))
    .map(([y, list]) => [y, y === 'Coming up' ? list.sort((a, b) => a.startDate.localeCompare(b.startDate)) : list.sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''))]);
}

function renderHome() {
  const trips = sortedTrips();
  const done = state.trips.filter((t) => !isPlanned(t));
  const countryList = [...new Set(done.flatMap((t) => tripDests(t).map((d) => d.country)))]
    .sort((a, b) => a.localeCompare(b));
  const countries = countryList.length;
  $('#app').innerHTML = `
    <div class="wrap">
      <section class="hero">
        <h1>${esc((areaList().find((a) => a.type === 'travel') || {}).title || state.site.title)}</h1>
        <div class="stats"><div><b>${done.length}</b><span>Trips</span></div><div class="${countries ? 'hasTip' : ''}" ${countries ? 'tabindex="0"' : ''}><b>${countries}</b><span>Countries</span>
          ${countries ? `<ul class="tip" role="tooltip">${countryList.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</div></div>
      </section>
      <div class="mapwho"><div id="map" class="map"></div><aside class="who" id="who"></aside></div>
      <div class="section-head"><h2>Trips</h2>${state.admin ? '<button class="primary" id="newTrip">+ New trip</button>' : ''}</div>
      ${trips.length ? yearGroups(trips).map(([year, list]) => `
        <section class="year${year === 'Coming up' ? ' upcoming' : ''}"><h3 class="year-h">${esc(year)}</h3><div class="year-n">${list.length} trip${list.length > 1 ? 's' : ''}</div>
        <div class="tiles">${list.map((t) => {
          const c = coverOf(t);
          const sub = isPlanned(t) ? fmtRange(t.startDate, t.endDate) : fmtRangeNoYear(t.startDate, t.endDate); // the year heading already says the year
          return `<div class="tilewrap" data-id="${esc(t.id)}"><a class="tile" href="#/trip/${t.id}">
            <div class="timg zcov" style="${c ? zcov(c, t.cropTile) : ''}"></div>
            <div class="tt">${esc(t.title)}</div><div class="ts">${esc(sub)}</div></a>${isPlanned(t) ? '<span class="planned">Planned</span>' : ''}${state.admin ? `<button type="button" class="tile-edit" data-edit="${t.id}" title="Edit this trip" aria-label="Edit ${esc(t.title)}">✎</button>` : ''}</div>`;
        }).join('')}</div></section>`).join('') : `<div class="empty">No trips yet.${state.admin ? ' Click “+ New trip” to add your first one.' : ''}</div>`}
    </div>`;

  const m = newMap('map');
  // one pin per country (or per US state, or city), at the middle of it; the "Who went" panel narrows them down
  const pinLayer = L.layerGroup().addTo(m), allPts = [];
  const drawPins = (shown) => {
    pinLayer.clearLayers();
    const spots = new Map(); // destKey -> { d, trips }
    for (const t of shown) for (const d of pinDests(t)) { // only what is on the trip itself, never its places
      const k = destKey(d);
      if (!spots.has(k)) spots.set(k, { d, trips: [] });
      spots.get(k).trips.push(t);
    }
    const pts = [];
    for (const [k, { d, trips }] of spots) {
      trips.sort((x, y) => (x.startDate || '9999').localeCompare(y.startDate || '9999'));
      const c = state.geoCenters?.[k]; // looked up from OpenStreetMap when the trip is saved
      if (!c) continue;
      pts.push([c.lat, c.lng]);
      L.marker([c.lat, c.lng], { icon: pinIcon(trips.every(isPlanned) ? '#9a958c' : undefined) }).addTo(pinLayer)
        .bindPopup(`<b>${esc(d.city || d.state || d.country)}</b>${d.city || d.state ? ' <span class="meta">· ' + esc([d.city ? d.state : '', d.city || d.state ? d.country : ''].filter(Boolean).join(', ') || d.country) + '</span>' : ''}${trips.map((t) => { const who = peopleOf(t).map((p) => p.name).join(', '); return `<br><a href="#/trip/${t.id}">${esc(t.title)}</a>${isPlanned(t) ? ' <span class="meta">(planned)</span>' : ''}${who ? ` <span class="meta">· ${esc(who)}</span>` : ''}${state.admin ? ` <a href="#" class="popedit" data-edit="${t.id}">✎ Edit</a>` : ''}`; }).join('')}`);
    }
    return pts;
  };
  allPts.push(...drawPins(state.trips));
  // ✎ Edit in a pin's popup opens the trip form right here
  m.on('popupopen', (e) => e.popup.getElement().querySelectorAll('[data-edit]').forEach((a) => {
    a.onclick = (ev) => { ev.preventDefault(); const t = state.trips.find((x) => x.id === a.dataset.edit); m.closePopup(); if (t) tripModal(t); };
  }));
  let curPts = allPts;
  const fitPts = (pts) => (pts.length ? m.fitBounds(pts, { padding: [30, 30], maxZoom: 6 }) : m.setView([25, 10], 2));
  fitPts(allPts);
  addResetControl(m, () => fitPts(curPts));

  // "Who went": click a name to see only that person's trips (one at a time)
  const picked = new Set();
  const who = $('#who');
  const people = (state.people || []).filter((p) => state.trips.some((t) => (t.people || []).includes(p.id)) || state.admin);
  const drawWho = (n) => {
    const names = [...picked].map((id) => (state.people.find((p) => p.id === id) || {}).name).filter(Boolean);
    who.innerHTML = `<div class="who-h">Who went</div>
      <div class="who-list">${people.map((p) => `<button type="button" data-p="${esc(p.id)}" class="${picked.has(p.id) ? 'on' : ''}">${esc(p.name)} <span>${state.trips.filter((t) => (t.people || []).includes(p.id)).length}</span></button>`).join('')}</div>
      <div class="who-status meta">${picked.size ? `${n} trip${n === 1 ? '' : 's'} with ${esc(names.join(' & '))}` : 'Click a name to see their trips'}</div>
      ${picked.size ? '<button type="button" class="small" data-all>Show everyone</button>' : ''}
      ${state.admin ? '<button type="button" class="small who-edit" data-names>✎ Edit names</button>' : ''}`;
    who.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { const was = picked.has(b.dataset.p); picked.clear(); if (!was) picked.add(b.dataset.p); apply(); })); // one person at a time; click again to show everyone
    const all = who.querySelector('[data-all]'); if (all) all.onclick = () => { picked.clear(); apply(); };
    const ed = who.querySelector('[data-names]'); if (ed) ed.onclick = peopleModal;
  };
  const apply = () => {
    const shown = state.trips.filter((t) => [...picked].every((id) => (t.people || []).includes(id)));
    const ids = new Set(shown.map((t) => t.id));
    curPts = picked.size ? drawPins(shown) : (drawPins(state.trips), allPts);
    fitPts(curPts);
    document.querySelectorAll('.tilewrap').forEach((w) => { w.hidden = !ids.has(w.dataset.id); });
    document.querySelectorAll('section.year').forEach((s) => {
      const n = s.querySelectorAll('.tilewrap:not([hidden])').length;
      s.hidden = !n;
      const c = s.querySelector('.year-n'); if (c) c.textContent = `${n} trip${n > 1 ? 's' : ''}`;
    });
    drawWho(shown.length);
  };
  drawWho(state.trips.length);

  document.querySelectorAll('.tile-edit').forEach((b) => b.onclick = () => tripModal(state.trips.find((t) => t.id === b.dataset.edit)));
  const nt = $('#newTrip'); if (nt) nt.onclick = () => tripModal();
}

function peopleModal() {
  const rows = (state.people || []).map((p) => ({ ...p }));
  const m = modal(`<h2>Who can go on trips</h2>
    <p class="hint">Each trip ticks who went. Add anyone (Travis, Meghan, a friend…). Removing a name takes it off every trip.</p>
    <div id="keyRows"></div>
    <button type="button" id="addPerson" class="small" style="margin-top:8px">+ Add a person</button>
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary" id="savePeople">Save</button></div>`);
  const box = $('#keyRows', m.el);
  const used = (id) => state.trips.filter((t) => (t.people || []).includes(id)).length;
  const draw = () => {
    box.innerHTML = '';
    rows.forEach((p, i) => {
      const r = document.createElement('div');
      r.className = 'keyrow';
      r.innerHTML = `<input type="text" value="${esc(p.name)}" maxlength="40" placeholder="Name" aria-label="Name"><button type="button" class="small danger" aria-label="Remove">✕</button>`;
      const [n, x] = r.children;
      n.oninput = () => { p.name = n.value; };
      x.onclick = () => {
        const k = p.id && used(p.id);
        if (k && !confirm(`${p.name} is on ${k} trip${k > 1 ? 's' : ''}. Remove anyway?`)) return;
        rows.splice(i, 1); draw();
      };
      box.appendChild(r);
    });
  };
  draw();
  $('#addPerson', m.el).onclick = () => { rows.push({ name: '' }); draw(); box.lastElementChild.querySelector('input').focus(); };
  $('#savePeople', m.el).onclick = async () => {
    if (rows.some((r) => !r.name.trim())) { $('.error', m.el).textContent = 'Give everyone a name (or remove the empty line).'; return; }
    try { await api('/api/people', { json: { people: rows }, method: 'PUT' }); m.close(); await refresh(); route(); toast('Names saved'); }
    catch (err) { $('.error', m.el).textContent = err.message; }
  };
}

function siteModal() {
  const m = modal(`<h2>Site title &amp; tagline</h2><form>
    <label>Title<input name="title" value="${esc(state.site.title)}" required></label>
    <label>Tagline<input name="tagline" value="${esc(state.site.tagline)}"></label>
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`);
  m.el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try { await api('/api/site', { json: f, method: 'PUT' }); m.close(); await refresh(); route(); }
    catch (err) { $('.error', m.el).textContent = err.message; }
  };
}

// ---------- trip form ----------
function tripModal(trip) {
  const m = modal(`<h2>${trip ? 'Edit trip' : 'New trip'}</h2><form>
    <label>Trip title<input name="title" value="${esc(trip?.title)}" placeholder="Summer in Italy" required></label>
    <div class="datepick"><div class="lbl">Dates <span class="hint" id="rangeText"></span></div>
      <input type="text" id="range"><input type="hidden" name="startDate" value="${esc(trip?.startDate)}"><input type="hidden" name="endDate" value="${esc(trip?.endDate)}">
      <button type="button" class="small" id="clearDates">Clear dates</button></div>
    <div class="dests"><div class="lbl">Where did you go? <span class="hint">(sets the pin on the map)</span></div>
      <div id="destChips" class="chips"></div>
      <div class="row"><input id="destQ" placeholder="Search a city, place, state or country" autocomplete="off"><button type="button" id="destGo">Search</button></div>
      <div class="results" id="destResults"></div>
      <div class="pickmap" id="destMap"></div>
      <div id="destPending"></div>
      <p class="hint">Search, or click the map. Pick the starting city or place — add more to include other countries.</p></div>
    <div class="who-pick"><div class="lbl">Who went?</div>
      <div class="chips">${(state.people || []).map((p) => `<label class="whochk"><input type="checkbox" name="people" value="${esc(p.id)}"${(trip?.people || []).includes(p.id) ? ' checked' : ''}> ${esc(p.name)}</label>`).join('')}</div></div>
    <label>About this trip<textarea name="summary" placeholder="Tell the story of the trip…">${esc(trip?.summary)}</textarea></label>
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary">${trip ? 'Save' : 'Create trip'}</button></div></form>`);
  // one calendar: click the first day, then the last day (click one day twice for a single-day trip)
  const form = m.el.querySelector('form');
  const startIn = form.elements.startDate, endIn = form.elements.endDate, text = $('#rangeText', m.el);
  const label = () => {
    text.textContent = !startIn.value ? '— click the first day, then the last day'
      : (!endIn.value || endIn.value === startIn.value) && !trip ? `— ${fmtDate(startIn.value)} (click another day to make it a range)`
      : `— ${fmtRange(startIn.value, endIn.value)}`;
  };
  const fp = flatpickr($('#range', m.el), {
    mode: 'range', inline: true, dateFormat: 'Y-m-d', showMonths: 1,
    defaultDate: [trip?.startDate, trip?.endDate && trip.endDate !== trip.startDate ? trip.endDate : null].filter(Boolean),
    onChange(sel, _s, inst) {
      const fmt = (d) => inst.formatDate(d, 'Y-m-d');
      startIn.value = sel[0] ? fmt(sel[0]) : '';
      endIn.value = sel[1] ? fmt(sel[1]) : sel[0] ? fmt(sel[0]) : '';
      label();
    },
  });
  $('#clearDates', m.el).onclick = () => { fp.clear(); startIn.value = endIn.value = ''; label(); };
  label();

  // where you went: search or click the map (like adding a place); the city / state / country are filled in for you
  const dests = (trip ? tripDests(trip) : []).map((d) => ({ ...d }));
  const destLabel = (d) => [d.city, d.state, d.country].filter(Boolean).join(', ');
  const chips = $('#destChips', m.el), found = $('#destResults', m.el), destQ = $('#destQ', m.el), pending = $('#destPending', m.el);
  const dm = L.map($('#destMap', m.el), { scrollWheelZoom: true, minZoom: 1.5 });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(dm);
  const dmarker = L.marker([0, 0], { icon: pinIcon() });
  const pts = dests.map((d) => { const c = state.geoCenters?.[destKey(d)]; return c && [c.lat, c.lng]; }).filter(Boolean);
  if (pts.length) dm.fitBounds(pts, { padding: [20, 20], maxZoom: 5 }); else dm.setView([25, 10], 1.5);
  setTimeout(() => dm.invalidateSize(), 60);
  m.el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dm.remove()));

  const drawChips = () => {
    chips.innerHTML = dests.length ? '' : '<span class="hint">Nothing added yet.</span>';
    dests.forEach((d, i) => {
      const c = document.createElement('span');
      c.className = 'chip';
      c.innerHTML = `${esc(destLabel(d))}<button type="button" aria-label="Remove ${esc(destLabel(d))}">✕</button>`;
      c.querySelector('button').onclick = () => { dests.splice(i, 1); drawChips(); };
      chips.appendChild(c);
    });
  };
  const addDest = (r) => {
    if (!dests.some((d) => destKey(d) === destKey(r))) dests.push(r);
    drawChips(); pending.innerHTML = ''; found.innerHTML = ''; destQ.value = '';
  };
  const show = (r, zoom) => { dmarker.setLatLng([r.lat, r.lng]).addTo(dm); dm.setView([r.lat, r.lng], zoom); };

  async function destSearch() {
    const q = destQ.value.trim(); if (!q) return;
    found.textContent = 'Searching…'; pending.innerHTML = '';
    try {
      const list = await api(`/api/destsearch?q=${encodeURIComponent(q)}`);
      found.innerHTML = list.length ? '' : '<p class="hint">Nothing found — try another spelling, or click the map.</p>';
      list.forEach((r) => {
        const b = document.createElement('button'); b.type = 'button';
        b.innerHTML = `${esc(r.title && r.title !== (r.city || r.state || r.country) ? r.title + ' → ' : '')}${esc(destLabel(r))} <span class="hint">· ${r.level}</span>`;
        b.onclick = () => { show(r, r.level === 'country' ? 4 : r.level === 'state' ? 6 : 10); addDest(r); };
        found.appendChild(b);
      });
    } catch (err) { found.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }
  $('#destGo', m.el).onclick = destSearch;
  destQ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); destSearch(); } });

  dm.on('click', async (e) => {
    dmarker.setLatLng(e.latlng).addTo(dm); found.innerHTML = '';
    pending.innerHTML = '<span class="hint">Looking that up…</span>';
    try {
      const r = await api(`/api/destfrom?lat=${e.latlng.lat}&lng=${e.latlng.lng}`);
      if (!r) { pending.innerHTML = '<span class="hint">That spot isn’t in a country — try another.</span>'; return; }
      pending.innerHTML = `<button type="button" class="small primary">+ Add ${esc(destLabel(r))}</button> <span class="hint">· ${r.level}</span>`;
      pending.querySelector('button').onclick = () => addDest(r);
    } catch (err) { pending.innerHTML = `<span class="error">${esc(err.message)}</span>`; }
  });
  drawChips();

  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target), f = Object.fromEntries(fd);
    f.people = fd.getAll('people');
    f.destinations = dests;
    try {
      const saved = trip ? await api(`/api/trips/${trip.id}`, { json: f, method: 'PUT' }) : await api('/api/trips', { json: f });
      dm.remove(); m.close(); await refresh();
      if (trip) route(); else location.hash = `#/trip/${saved.id}`;
    } catch (err) { $('.error', m.el).textContent = err.message; }
  };
}

// ---------- place form ----------
function placeModal(trip, place, defaultPartId) {
  // the tiles this place sits among (same part of the trip), in page order, for the Position box
  const partNow = place ? place.partId || null : defaultPartId || null;
  const peers = sortedPlaces(trip).filter((p) => (p.partId || null) === partNow && (!place || p.id !== place.id));
  const posNow = place ? sortedPlaces(trip).filter((p) => (p.partId || null) === partNow).findIndex((p) => p.id === place.id) + 1 : peers.length + 1;
  const m = modal(`<h2>${place ? 'Edit place' : 'Add a place'}</h2><form>
    <label class="chk" style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="onMap" style="width:auto;margin:0" ${!place || onMap(place) ? 'checked' : ''}> Show on the map, with a number</label>
    <div id="mapbits">
    <label>Search for it<div class="row"><input id="q" placeholder="e.g. Colosseum, Rome" autocomplete="off"><button type="button" id="go">Search</button></div></label>
    <div class="results" id="results"></div>
    <div class="pickmap" id="pickmap"></div>
    <p class="hint" id="coords">Type the city and country above (e.g. Battambang, Cambodia), then pick it from the list.</p>
    </div>
    <label>Position <span class="hint">— where this tile goes on the page (1 = first)</span><input type="number" id="pos" min="1" max="${peers.length + 1}" value="${posNow}" style="max-width:90px"></label>
    <label>Name<input name="name" value="${esc(place?.name)}" required placeholder="What do you want to call this place?"></label>
    ${partSelect(trip, place ? place.partId : defaultPartId)}
    <label>Dates visited <span class="hint" id="visitHint"></span><input type="text" id="visitDates" placeholder="Click to choose the day(s)" readonly></label>
    <input type="hidden" name="date" value="${esc(place?.date)}"><input type="hidden" name="endDate" value="${esc(place?.endDate)}">
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary">${place ? 'Save' : 'Add place'}</button></div></form>`);
  const el = m.el;
  let pick = place ? { lat: place.lat, lng: place.lng } : null;
  const pm = L.map($('#pickmap', el), { scrollWheelZoom: true });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(pm);
  let marker = null;
  const setPick = (lat, lng, zoom) => {
    pick = { lat, lng };
    if (marker) marker.setLatLng([lat, lng]); else marker = L.marker([lat, lng], { icon: pinIcon(groupColor(trip)) }).addTo(pm);
    if (zoom) pm.setView([lat, lng], zoom);
    $('#coords', el).textContent = `Pin set at ${lat.toFixed(4)}, ${lng.toFixed(4)} — click the map to move it.`;
  };
  if (place && onMap(place)) setPick(place.lat, place.lng, 11); else pm.setView([25, 10], 2);
  const mapBox = $('#onMap', el), showBits = () => { $('#mapbits', el).hidden = !mapBox.checked; if (mapBox.checked) setTimeout(() => pm.invalidateSize(), 50); };
  mapBox.onchange = showBits; showBits();
  pm.on('click', (e) => setPick(e.latlng.lat, e.latlng.lng));
  setTimeout(() => pm.invalidateSize(), 50);

  // dates visited: one calendar, pick a day or a range. A new place starts with the whole trip's dates selected;
  // the calendar only allows days inside the trip (unless this place already has dates outside it).
  const form = el.querySelector('form');
  const dateIn = form.elements.date, endIn = form.elements.endDate, hint = $('#visitHint', el);
  const tStart = trip.startDate || trip.endDate, tEnd = trip.endDate || trip.startDate;
  const span = (a, b) => (b && b !== a ? [a, b] : [a]);
  const initial = place ? (place.date ? span(place.date, place.endDate) : []) : (tStart ? span(tStart, tEnd) : []);
  const limit = !!tStart && initial.every((d) => d >= tStart && d <= tEnd);
  const sync = (sel, inst) => {
    const f = (d) => inst.formatDate(d, 'Y-m-d');
    dateIn.value = sel[0] ? f(sel[0]) : '';
    endIn.value = sel[1] ? f(sel[1]) : (sel[0] ? f(sel[0]) : '');
    hint.textContent = limit ? `— within the trip (${fmtRange(tStart, tEnd)})` : '';
  };
  flatpickr($('#visitDates', el), {
    mode: 'range', dateFormat: 'Y-m-d', altInput: true, altFormat: 'M j, Y', locale: { rangeSeparator: ' – ' }, static: true,
    defaultDate: initial, minDate: limit ? tStart : undefined, maxDate: limit ? tEnd : undefined,
    onReady: (sel, _s, inst) => sync(sel, inst), onChange: (sel, _s, inst) => sync(sel, inst),
  });

  async function search() {
    const q = $('#q', el).value.trim(); if (!q) return;
    const box = $('#results', el); box.textContent = 'Searching…';
    try {
      const list = await api(`/api/geocode?q=${encodeURIComponent(q)}`);
      box.innerHTML = list.length ? '' : '<p class="hint">Nothing found — try another spelling, or click the map.</p>';
      list.forEach((r) => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = r.name;
        b.onclick = () => {
          setPick(r.lat, r.lng, 12);
          const n = el.querySelector('[name=name]'); if (!n.value) n.value = r.name.split(',')[0];
          box.innerHTML = '';
        };
        box.appendChild(b);
      });
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }
  $('#go', el).onclick = search;
  $('#q', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });

  el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const shown = mapBox.checked;
    if (shown && !pick) { $('.error', el).textContent = 'Please type the city above and pick it from the list (or click the map).'; return; }
    const f = { ...Object.fromEntries(new FormData(e.target)), ...(pick || {}), onMap: shown };
    try {
      let saved;
      if (place) saved = await api(`/api/trips/${trip.id}/places/${place.id}`, { json: f, method: 'PUT' });
      else saved = await api(`/api/trips/${trip.id}/places`, { json: f });
      // put the tile at the chosen position among the others in the same part of the trip
      const pid = place ? place.id : saved.id;
      const partAfter = f.partId !== undefined ? f.partId || null : partNow;
      if (pid && partAfter === partNow) {
        const pos = Math.min(Math.max(parseInt($('#pos', el).value, 10) || posNow, 1), peers.length + 1);
        const ids = peers.map((p) => p.id); ids.splice(pos - 1, 0, pid);
        if (pos !== posNow || !place) await api(`/api/trips/${trip.id}/place-order`, { method: 'PUT', json: { ids } });
      }
      pm.remove(); m.close(); await refresh(); route();
    } catch (err) { $('.error', el).textContent = err.message; }
  };
  el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => pm.remove()));
}

// ---------- cover photos: upload or choose a photo, zoom in and drag it to set what a card shows ----------
// o = { title, hint, aspect, pool: [photos to choose from], poolHint, current: the photo shown now, crop: { x, y, z } | null,
//       upload: async (file) => photo, onSave: async (photo, crop) => {}, onAuto?: async () => {} (back to the automatic photo) }
function coverPicker(o) {
  let sel = o.current || null; // the photo that will become the cover
  const norm = (c) => ({ x: c ? c.x : 50, y: c ? c.y : 50, z: (c && c.z) || 1 });
  const saved = () => norm(o.crop);
  let crop = saved();
  const wide = String(o.aspect).split('/').map(Number);
  const frameW = wide[0] >= wide[1] ? 300 : 200;

  const m = modal(`<h2>${o.title}</h2>
    <div id="cropArea"></div>
    <div class="cover-actions"><button type="button" id="upCover">Upload a new photo</button></div>
    ${o.pool.length ? `<p class="hint" style="margin-top:14px">…or choose one you’ve already added${o.poolHint || ''}:</p>
      <div class="photos coverpool" id="coverPool">${o.pool.map((p) => `<button type="button" data-id="${p.id}"><img loading="lazy" src="${thumbUrl(p)}" alt=""></button>`).join('')}</div>` : ''}
    <div class="error"></div>
    <div class="btns">${o.onAuto ? '<button type="button" id="cvAuto" class="small" title="Stop using a chosen photo and pick one automatically">Automatic photo</button>' : ''}<button type="button" id="cropReset" class="small" style="margin-right:auto">Reset</button><button type="button" data-close>Cancel</button><button class="primary" id="coverSave">Save</button></div>`);

  const outline = () => m.el.querySelectorAll('#coverPool [data-id]').forEach((b) => { b.style.outline = sel && b.dataset.id === sel.id ? '3px solid var(--accent)' : ''; });
  const paint = (f) => {
    f.style.setProperty('--pos', `${crop.x}% ${crop.y}%`);
    f.style.setProperty('--z', crop.z);
    const zr = $('#cvZoom', m.el); if (zr) { zr.value = crop.z; $('#cvZoomVal', m.el).textContent = `${Math.round(crop.z * 100)}%`; }
  };

  function renderCrop() {
    const area = $('#cropArea', m.el);
    $('#coverSave', m.el).disabled = !sel;
    $('#cropReset', m.el).hidden = !sel;
    outline();
    if (!sel) { area.innerHTML = '<p class="hint">Upload a photo, or choose one below, to set the cover.</p>'; return; }
    area.innerHTML = `<p class="hint">${o.hint} Drag the photo in the frame to choose what shows, and use the slider to zoom in.</p>
      <div class="crop-frame zcov" style="aspect-ratio:${o.aspect};width:min(100%, ${frameW}px)"></div>
      <div class="zoomrow"><span>Fill</span><input type="range" id="cvZoom" min="1" max="3" step="0.05" value="${crop.z}" aria-label="Zoom"><span>Zoom in</span><b id="cvZoomVal"></b></div>`;
    const img = new Image();
    img.src = photoUrl(sel);
    const f = area.querySelector('.crop-frame');
    f.style.setProperty('--img', `url('${photoUrl(sel)}')`);
    paint(f);
    $('#cvZoom', m.el).oninput = (e) => { crop.z = Number(e.target.value); paint(f); };
    f.addEventListener('pointerdown', (e) => {
      if (!img.naturalWidth) return;
      e.preventDefault();
      try { f.setPointerCapture(e.pointerId); } catch { /* keeps working without capture */ }
      const fw = f.clientWidth, fh = f.clientHeight;
      const scale = Math.max(fw / img.naturalWidth, fh / img.naturalHeight) * crop.z;
      const ox = img.naturalWidth * scale - fw, oy = img.naturalHeight * scale - fh; // how far the photo overhangs each way
      const start = { x: e.clientX, y: e.clientY, kx: crop.x, ky: crop.y };
      f.classList.add('drag');
      const move = (ev) => {
        if (ox > 0.5) crop.x = Math.min(100, Math.max(0, start.kx - ((ev.clientX - start.x) / ox) * 100));
        if (oy > 0.5) crop.y = Math.min(100, Math.max(0, start.ky - ((ev.clientY - start.y) / oy) * 100));
        paint(f);
      };
      const up = () => { f.classList.remove('drag'); f.removeEventListener('pointermove', move); f.removeEventListener('pointerup', up); f.removeEventListener('pointercancel', up); };
      f.addEventListener('pointermove', move); f.addEventListener('pointerup', up); f.addEventListener('pointercancel', up);
    });
  }

  // a different photo starts centered; going back to the current cover brings back its saved crop
  const choose = (photo) => { sel = photo; crop = o.current && photo.id === o.current.id ? saved() : norm(null); renderCrop(); };

  m.el.querySelectorAll('#coverPool [data-id]').forEach((b) => b.onclick = () => choose(o.pool.find((p) => String(p.id) === b.dataset.id)));
  $('#cropReset', m.el).onclick = () => { crop = norm(null); renderCrop(); };
  const auto = $('#cvAuto', m.el);
  if (auto) auto.onclick = async () => { try { await o.onAuto(); m.close(); await refresh(); route(); toast('Back to the automatic photo'); } catch (e) { $('.error', m.el).textContent = e.message; } };

  $('#upCover', m.el).onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = PHOTO_ACCEPT;
    inp.onchange = async () => {
      if (!inp.files[0]) return;
      const btn = $('#upCover', m.el);
      btn.disabled = true; btn.textContent = 'Uploading…';
      try {
        choose(await o.upload(inp.files[0])); // the picker and crop preview can use it right away
      } catch (e) { $('.error', m.el).textContent = e.message; }
      btn.disabled = false; btn.textContent = 'Upload a new photo';
    };
    inp.click();
  };

  $('#coverSave', m.el).onclick = async () => {
    if (!sel) return;
    try {
      await o.onSave(sel, { x: Math.round(crop.x * 10) / 10, y: Math.round(crop.y * 10) / 10, z: Math.round(crop.z * 100) / 100 });
      m.close(); await refresh(); route(); toast('Cover photo saved');
    } catch (e) { $('.error', m.el).textContent = e.message; }
  };
  renderCrop();
}

// the cover of a trip, one of its places, or an entry (trip.area is set for entries)
function coverModal(trip, place) {
  const target = place || trip;
  coverPicker({
    title: `Cover photo${place ? ` — ${esc(place.name)}` : ''}`,
    hint: place ? 'This photo shows on this place’s card on the trip page.' : trip.area ? 'This photo shows on this page’s card.' : 'The whole photo shows at the top of the page; the small thumbnail on the home page is what you set here.',
    aspect: place ? '16 / 10' : '1 / 1.1',
    pool: place ? trip.photos.filter((p) => p.placeId === place.id) : trip.photos,
    poolHint: place ? ' to this place' : '',
    current: place ? placeCover(trip, place) : coverOf(trip),
    crop: target.cropTile,
    upload: (file) => uploadPhoto(trip, file, place ? place.id : null),
    onSave: async (photo, crop) => {
      if (place) {
        await api(`/api/trips/${trip.id}/places/${place.id}/cover`, { json: { photoId: photo.id }, method: 'PUT' });
        await api(`/api/trips/${trip.id}/places/${place.id}/crop`, { json: { cropTile: crop }, method: 'PUT' });
      } else await api(baseOf(trip), { json: { coverPhotoId: photo.id, cropTile: crop }, method: 'PUT' });
    },
  });
}

// the card of a part of a trip (e.g. Japan) on the trip page
function partCoverModal(trip, part) {
  const inPart = (p) => {
    const pl = trip.places.find((x) => x.id === p.placeId);
    if (pl) return pl.partId === part.id;
    const ex = (trip.extras || []).find((x) => x.id === p.extraId);
    return !!ex && ex.partId === part.id;
  };
  coverPicker({
    title: `Cover photo — ${esc(part.title)}`,
    hint: 'This photo shows on this part’s card on the trip page.',
    aspect: '16 / 10',
    pool: trip.photos.filter(inPart),
    poolHint: ' to this part',
    current: partCover(trip, part),
    crop: ownPartCover(trip, part) ? part.cropTile : null,
    upload: (file) => uploadPhoto(trip, file, null),
    onSave: (photo, crop) => api(`/api/trips/${trip.id}/parts/${part.id}`, { method: 'PUT', json: { coverPhotoId: photo.id, cropTile: crop } }),
    onAuto: () => api(`/api/trips/${trip.id}/parts/${part.id}`, { method: 'PUT', json: { coverPhotoId: null, cropTile: null } }),
  });
}

// ---------- photo upload ----------
// Big photos are shrunk in the browser first (to at most 3000 px), so pages stay quick; HEIC is converted to JPEG first.
async function prepareFile(file) {
  if (file.size < 4 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 3000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

// ---------- HEIC (iPhone) photos -> JPEG, in the browser ----------
// Safari opens HEIC by itself; Chrome on Windows can use the system's HEIF codec; otherwise a small library
// (heic-to) does it, and last of all the old site's converter service.
async function heicToJpeg(file) {
  const out = (blob) => new File([blob], file.name.replace(/\.(heic|heif)$/i, '') + '.jpg', { type: 'image/jpeg' });
  const viaCanvas = async (src, w, h) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(src, 0, 0);
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
  };
  try { const bmp = await createImageBitmap(file); const b = await viaCanvas(bmp, bmp.width, bmp.height); if (b) return out(b); } catch {}
  try {
    if ('ImageDecoder' in window) {
      const { image } = await new ImageDecoder({ data: file.stream(), type: 'image/heic' }).decode();
      const b = await viaCanvas(image, image.displayWidth, image.displayHeight); if (b) return out(b);
    }
  } catch {}
  try {
    const { heicTo } = await import('https://cdn.jsdelivr.net/npm/heic-to@1.0.3/dist/heic-to.esm.js');
    return out(await heicTo({ blob: file, toType: 'image/jpeg', quality: 0.88 }));
  } catch {}
  try {
    const r = await fetch('https://heic-converter-3crotonlakes-projects.vercel.app/api/convert', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer() });
    if (r.ok) return out(await r.blob());
  } catch {}
  throw new Error('couldn’t convert this iPhone (HEIC) photo — please save it as JPEG first');
}

// width and height of a picture or video file (0 if the browser can't tell)
async function mediaSize(file, video) {
  try {
    if (!video) { const b = await createImageBitmap(file); return { width: b.width, height: b.height }; }
    const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
    const url = URL.createObjectURL(file); v.src = url;
    await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = no; setTimeout(no, 8000); });
    URL.revokeObjectURL(url);
    return { width: v.videoWidth, height: v.videoHeight };
  } catch { return { width: 0, height: 0 }; }
}

// Where an upload goes in the bucket: one folder per trip or page.
const folderFor = (o) => (o && o.id ? (o.area ? 'pages/' : 'trips/') + String(o.id).slice(0, 8) : 'misc');

// Send a file to R2. Small files go in one request; big videos (over ~90 MB, as most phone videos are) in 50 MB chunks.
const MP_THRESHOLD = 90 * 1024 * 1024, MP_CHUNK = 50 * 1024 * 1024;
async function putFile(file, folder, onProgress) {
  let type = file.type || 'image/jpeg';
  if (type === 'video/quicktime') type = 'video/mp4'; // lets Chrome play iPhone .mov files
  const q = (extra) => new URLSearchParams({ folder, name: file.name, ...extra }).toString();
  const check = async (r, what) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `${what} failed (${r.status})`); return d; };
  if (file.size <= MP_THRESHOLD) {
    return (await check(await fetch('/api/upload?' + q(), { method: 'POST', headers: { 'Content-Type': type }, body: file, credentials: 'same-origin' }), 'Upload')).publicId;
  }
  const { key, uploadId } = await check(await fetch('/api/upload-mp/create?' + q(), { method: 'POST', headers: { 'X-File-Type': type }, credentials: 'same-origin' }), 'Upload');
  const kq = (extra) => new URLSearchParams({ key, uploadId, ...extra }).toString();
  const parts = [], n = Math.ceil(file.size / MP_CHUNK);
  try {
    for (let i = 0; i < n; i++) {
      if (onProgress) onProgress(Math.round((i / n) * 100));
      let r = null;
      for (let tries = 0; ; tries++) {
        r = await fetch('/api/upload-mp/part?' + kq({ part: i + 1 }), { method: 'PUT', body: file.slice(i * MP_CHUNK, (i + 1) * MP_CHUNK), credentials: 'same-origin' }).catch(() => null);
        if (r && r.ok) break;
        if (tries >= 2) throw new Error(`upload failed on chunk ${i + 1} of ${n}`);
        await new Promise((ok) => setTimeout(ok, 2000 * (tries + 1)));
      }
      parts.push(await r.json());
    }
    return (await check(await fetch('/api/upload-mp/complete?' + kq(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parts }), credentials: 'same-origin' }), 'Upload')).publicId;
  } catch (err) {
    fetch('/api/upload-mp/abort?' + kq(), { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    throw err;
  }
}

// Upload one photo or video. Returns what the trip or page needs to record it.
async function uploadAsset(file, owner) {
  if (!state.photosReady) throw new Error('Photo storage (R2) isn’t connected yet — see SETUP.md.');
  const video = isVideoFile(file);
  let f = file;
  if (!video && (/\.hei[cf]$/i.test(f.name) || /hei[cf]/i.test(f.type))) f = await heicToJpeg(f);
  if (!video) f = await prepareFile(f);
  const size = await mediaSize(f, video);
  const publicId = await putFile(f, folderFor(owner), (pc) => toast(`Uploading video… ${pc}%`, 120000));
  return { publicId, ...size, video };
}

// Upload one photo, then record it on the trip. Returns the new photo.
async function uploadPhoto(trip, file, placeId, extraId) {
  const photo = await api(`${baseOf(trip)}/photos`, { json: { ...(await uploadAsset(file, trip)), placeId: placeId || null, extraId: extraId || null } });
  trip.photos.push(photo);
  return photo;
}

// "+ Add photos": choose where they come from (this device or Google Photos), when Google Photos is set up.
function pickPhotos(trip, placeId, extraId) {
  if (!state.gpClientId) return pickFiles(trip, placeId, extraId);
  const m = modal(`<h2>Add photos or videos</h2>
    <div class="pick-src">
      <button type="button" class="primary" data-src="files">📁 From this computer or phone</button>
      <button type="button" class="primary" data-src="gp">🖼️ From Google Photos</button>
    </div>
    <div class="btns"><button type="button" data-close>Cancel</button></div>`);
  m.el.querySelector('[data-src=files]').onclick = () => { m.close(); pickFiles(trip, placeId, extraId); };
  m.el.querySelector('[data-src=gp]').onclick = () => { m.close(); googlePhotos(trip, placeId, extraId); };
}

// ---------- Google Photos (the Picker API: you choose photos in Google's own window, then we copy them here) ----------
const GP_SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const GP_API = 'https://photospicker.googleapis.com/v1';
const gp = { token: null, exp: 0, client: null };

function gpLoadGis() {
  if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
  if (gp.loading) return gp.loading;
  gp.loading = new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = ok; s.onerror = () => { gp.loading = null; no(new Error('Could not load Google sign-in')); };
    document.head.appendChild(s);
  });
  return gp.loading;
}

function gpToken() {
  if (gp.token && Date.now() < gp.exp - 60000) return Promise.resolve(gp.token);
  return new Promise((ok, no) => {
    if (!gp.client) gp.client = google.accounts.oauth2.initTokenClient({ client_id: state.gpClientId, scope: GP_SCOPE, callback: () => {} });
    gp.client.callback = (r) => {
      if (r.error) return no(new Error(r.error_description || r.error));
      gp.token = r.access_token; gp.exp = Date.now() + (Number(r.expires_in) || 3600) * 1000; ok(gp.token);
    };
    gp.client.error_callback = (e) => no(new Error(e && e.type === 'popup_closed' ? 'Google sign-in was closed' : 'Google sign-in failed'));
    gp.client.requestAccessToken({ prompt: '' });
  });
}

async function gpApi(path, opts = {}) {
  const r = await fetch(GP_API + path, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + gp.token } });
  if (!r.ok) { if (r.status === 401) gp.token = null; throw new Error('Google Photos error ' + r.status); }
  return r.status === 204 ? null : r.json();
}

async function googlePhotos(trip, placeId, extraId) {
  let session = null, cancelled = false, m = null;
  try {
    await gpLoadGis();
    await gpToken();
    session = await gpApi('/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    m = modal(`<h2>Google Photos</h2>
      <p>Choose your photos and videos in Google Photos and tap <b>Done</b>, then come back here — they'll be added automatically.</p>
      <p><a class="btn primary" href="${esc(session.pickerUri)}" target="_blank" rel="noopener">Open Google Photos</a></p>
      <p class="meta" id="gpStatus">Waiting for your selection…</p>
      <div class="btns"><button type="button" data-close>Cancel</button></div>`);
    m.el.querySelector('[data-close]').addEventListener('click', () => { cancelled = true; });
    // wait for the selection (Google says how often to check)
    const secs = (v, d) => { const n = parseFloat(v); return isNaN(n) ? d : n; };
    let every = secs(session.pollingConfig && session.pollingConfig.pollInterval, 4) * 1000;
    const until = Date.now() + Math.min(secs(session.pollingConfig && session.pollingConfig.timeoutIn, 1800), 1800) * 1000;
    let picked = false;
    while (!cancelled && Date.now() < until) {
      await new Promise((ok) => setTimeout(ok, Math.max(every, 2000)));
      if (cancelled) break;
      const s = await gpApi('/sessions/' + encodeURIComponent(session.id));
      if (s.mediaItemsSet) { picked = true; break; }
      if (s.pollingConfig && s.pollingConfig.pollInterval) every = secs(s.pollingConfig.pollInterval, 4) * 1000;
    }
    if (!picked) { if (!cancelled) toast('Google Photos selection timed out — try again'); return; }
    m.close();
    let items = [], page = '';
    do {
      const r = await gpApi('/mediaItems?sessionId=' + encodeURIComponent(session.id) + '&pageSize=100' + (page ? '&pageToken=' + encodeURIComponent(page) : ''));
      items = items.concat(r.mediaItems || []); page = r.nextPageToken || '';
    } while (page);
    if (!items.length) { toast('No photos were selected'); return; }
    let added = 0; const failed = [];
    for (const [i, it] of items.entries()) {
      const mf = it.mediaFile || {}, md = mf.mediaFileMetadata || {};
      const isVideo = it.type === 'VIDEO' || /^video\//.test(mf.mimeType || '');
      const name = (mf.filename || (isVideo ? 'video.mp4' : 'photo.jpg'));
      toast(`${isVideo ? 'Copying video' : 'Adding photo'} ${i + 1} of ${items.length} from Google Photos…`, 180000);
      try {
        if (isVideo) { // Google's video server won't let a browser download it, so the site's server copies it
          const r = await fetch('/api/gp-fetch', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: mf.baseUrl + '=dv', token: gp.token, folder: folderFor(trip), name }) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || 'video copy failed');
          const photo = await api(`${baseOf(trip)}/photos`, { json: { publicId: d.publicId, width: Number(md.width) || 0, height: Number(md.height) || 0, video: true, placeId: placeId || null, extraId: extraId || null } });
          trip.photos.push(photo);
        } else { // =w2400-h2400 gives a resized JPEG, also for HEIC originals
          const r = await fetch(mf.baseUrl + '=w2400-h2400', { headers: { Authorization: 'Bearer ' + gp.token } });
          if (!r.ok) throw new Error('download failed (' + r.status + ')');
          const blob = await r.blob();
          const type = (blob.type || 'image/jpeg').split(';')[0];
          const ext = { 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic', 'image/heif': '.heic' }[type] || '.jpg';
          await uploadPhoto(trip, new File([blob], name.replace(/\.[^.]+$/, '') + ext, { type }), placeId, extraId);
        }
        added++;
      } catch (err) { failed.push(`${name} (${err.message})`); }
    }
    await refresh(); route();
    if (failed.length) alert(`Added ${added} of ${items.length} from Google Photos.\n\nThese didn’t come across:\n• ${failed.join('\n• ')}`);
    toast(`Added ${added} from Google Photos`);
  } catch (err) {
    if (m) m.close();
    toast('❌ ' + err.message, 6000);
  } finally {
    if (session && gp.token) fetch(GP_API + '/sessions/' + encodeURIComponent(session.id), { method: 'DELETE', headers: { Authorization: 'Bearer ' + gp.token } }).catch(() => {});
  }
}

function pickFiles(trip, placeId, extraId) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = PHOTO_ACCEPT; inp.multiple = true;
  inp.onchange = async () => {
    const files = [...inp.files];
    if (!files.length) return;
    // one photo per request: big photos can't sink the rest, and you see progress
    let added = 0; const failed = [];
    for (const [i, f] of files.entries()) {
      toast(`Uploading photo ${i + 1} of ${files.length}…`, 120000);
      try { await uploadPhoto(trip, f, placeId, extraId); added++; }
      catch (err) { failed.push(`${f.name} (${err.message})`); }
    }
    await refresh(); route();
    if (failed.length) {
      alert(`Added ${added} of ${files.length} photos.\n\nThese didn’t upload:\n• ${failed.join('\n• ')}`);
      toast(`Added ${added} of ${files.length}`);
    } else toast(`Added ${added} photo${added > 1 ? 's' : ''}`);
  };
  inp.click();
}

// ---------- trip page ----------
// Page header: title on the left, the whole cover photo (uncropped) on the right. Click the photo to enlarge it.
const splitHead = (title, meta, photo, extra = '') => `<div class="split">
  <div class="split-text"><h1>${esc(title)}</h1>${meta ? `<div class="meta">${esc(meta)}</div>` : ''}${extra}</div>
  ${photo ? `<button class="split-img" id="headPhoto" aria-label="Enlarge cover photo"><img src="${photoUrl(photo)}" alt=""></button>` : ''}</div>`;

// The numbered cards for a list of stops (the whole trip, or one part of it). When the trip has parts, an editor can move stops into them.
const placeCardsHtml = (trip, list) => {
  const mover = state.admin && (trip.parts || []).length > 0;
  let n = 0;
  const cards = list.map((p) => {
    const pc = placeCover(trip, p), i = onMap(p) ? n++ : -1;
    return `<div class="pcardwrap" data-place="${p.id}"><a class="pcard" href="#/trip/${trip.id}/place/${p.id}">
      <div class="pimg zcov" ${pc ? `style="${zcov(pc, p.cropTile)}"` : ''}>${i >= 0 ? `<span class="num" style="background:${groupColor(trip)}">${i + 1}</span>` : ''}</div>
      <div class="pbody"><h3>${esc(p.name)}</h3>
      <div class="meta">${esc(fmtRangeNoYear(p.date, p.endDate))}</div></div></a>
      ${mover ? `<button type="button" class="tile-edit pmove" title="Move to a part of the trip" aria-label="Move ${esc(p.name)} to a part">⇄</button>` : ''}</div>`;
  }).join('');
  return `<div class="pbox">${mover && list.length ? `<div class="toolbar"><button type="button" class="small pSel" title="Tick several places, then move them into a part together">☑ Select places</button></div>
    <div class="selbar pbar" hidden><span class="selcount">0 selected</span><button type="button" class="small primary pMove" disabled>Move to…</button><button type="button" class="small pAll">Select all</button><button type="button" class="small pDone">Done</button></div>` : ''}
    <div class="pcards">${cards}</div></div>`;
};

// Drag place tiles to put them in a different order (admin only). Tiles with dates still sort by date.
function mountPlaceSorter(trip, box) {
  const cards = box && box.querySelector('.pcards');
  if (!state.admin || !cards || !window.Sortable || cards.children.length < 2) return;
  box.insertAdjacentHTML('afterbegin', '<p class="hint">Drag a tile to change the order of the places.</p>');
  new Sortable(cards, {
    animation: 150, draggable: '.pcardwrap', filter: '.tile-edit', preventOnFilter: false,
    delay: 250, delayOnTouchOnly: true, touchStartThreshold: 8, ghostClass: 'drag-ghost',
    onEnd: async (e) => {
      if (e.oldIndex === e.newIndex) return;
      const ids = [...cards.querySelectorAll('.pcardwrap')].map((w) => w.dataset.place);
      try { await api(`/api/trips/${trip.id}/place-order`, { method: 'PUT', json: { ids } }); await refresh(); route(); toast('Order saved'); }
      catch (err) { toast(err.message); }
    },
  });
}

// Moving stops into a part of the trip: the ⇄ on a card moves that stop, or tick several with "Select places".
function mountPlaceMover(trip, box, fromPartId) {
  const bar = box && box.querySelector('.pbar');
  if (!bar) return;
  const cards = box.querySelector('.pcards'), toggle = box.querySelector('.pSel');
  const picked = new Set();
  let on = false;
  const refreshBar = () => { bar.querySelector('.selcount').textContent = `${picked.size} selected`; bar.querySelector('.pMove').disabled = !picked.size; };
  const setOn = (v) => {
    on = v; cards.classList.toggle('selecting', v); bar.hidden = !v; toggle.hidden = v;
    if (!v) { picked.clear(); cards.querySelectorAll('.pcardwrap.picked').forEach((w) => w.classList.remove('picked')); }
    refreshBar();
  };
  const tick = (wrap, yes) => { wrap.classList.toggle('picked', yes); if (yes) picked.add(wrap.dataset.place); else picked.delete(wrap.dataset.place); };
  toggle.onclick = () => setOn(true);
  bar.querySelector('.pDone').onclick = () => setOn(false);
  bar.querySelector('.pAll').onclick = () => {
    const wraps = [...cards.querySelectorAll('.pcardwrap')], all = wraps.every((w) => picked.has(w.dataset.place));
    wraps.forEach((w) => tick(w, !all)); refreshBar();
  };
  bar.querySelector('.pMove').onclick = () => placeToPartModal(trip, [...picked], fromPartId);
  cards.addEventListener('click', (e) => {
    const wrap = e.target.closest('.pcardwrap');
    if (!wrap) return;
    if (e.target.closest('.pmove')) { e.preventDefault(); e.stopPropagation(); placeToPartModal(trip, [wrap.dataset.place], fromPartId); return; }
    if (!on) return;
    e.preventDefault(); e.stopPropagation();
    tick(wrap, !picked.has(wrap.dataset.place)); refreshBar();
  }, true);
}

function placeToPartModal(trip, ids, fromPartId) {
  const parts = trip.parts || [];
  const one = ids.length === 1 ? (trip.places.find((p) => p.id === ids[0]) || {}).name : '';
  const m = modal(`<h2>Move ${one ? esc(one) : ids.length + ' places'} to…</h2>
    <div class="movelist">${parts.map((x) => `<button type="button" data-p="${x.id}" ${x.id === fromPartId ? 'disabled' : ''}>${esc(x.title)}${x.id === fromPartId ? ' · where it is now' : ''}</button>`).join('')}
      <button type="button" data-p="" ${!fromPartId ? 'disabled' : ''}>The whole trip (no part)${!fromPartId ? ' · where it is now' : ''}</button></div>
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button></div>`);
  m.el.querySelectorAll('[data-p]').forEach((b) => b.onclick = async () => {
    try {
      for (const id of ids) {
        const p = trip.places.find((x) => x.id === id);
        await api(`/api/trips/${trip.id}/places/${id}`, { method: 'PUT', json: { name: p.name, lat: p.lat, lng: p.lng, onMap: onMap(p), date: p.date, endDate: p.endDate, partId: b.dataset.p } });
      }
      m.close(); await refresh(); route(); toast(ids.length === 1 ? 'Moved' : `Moved ${ids.length} places`);
    } catch (err) { $('.error', m.el).textContent = err.message; }
  });
}

// The map of a trip or of one part: numbered pins joined by a dotted line, or plain pins when `numbered` is false (a trip made of several parts).
function mountTripMap(trip, list, numbered) {
  list = list.filter(onMap);
  if (!list.length) { if (map) { map.remove(); map = null; } return; }
  const m = newMap('map');
  const pts = list.map((p, i) => {
    const icon = numbered
      ? L.divIcon({ className: '', html: `<div class="numpin" style="background:${groupColor(trip)}">${i + 1}</div>`, iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -14] })
      : pinIcon(groupColor(trip));
    L.marker([p.lat, p.lng], { icon }).addTo(m).bindPopup(`<b>${esc(p.name)}</b><br><a href="#/trip/${trip.id}/place/${p.id}">See details</a>`);
    return [p.lat, p.lng];
  });
  if (numbered && pts.length > 1) L.polyline(pts, { color: '#c4552d', weight: 2, dashArray: '6 8', opacity: .7 }).addTo(m);
  const fitTrip = () => m.fitBounds(pts, { padding: [40, 40], maxZoom: 10 });
  fitTrip();
  addResetControl(m, fitTrip);
}

const ownPartCover = (trip, part) => trip.photos.find((p) => p.id === part.coverPhotoId); // the picture chosen for the part
const partCover = (trip, part) => {
  const own = ownPartCover(trip, part);
  if (own) return own;
  const withPhoto = sortedPlaces(trip).filter((p) => p.partId === part.id).map((p) => placeCover(trip, p)).find(Boolean);
  return withPhoto || trip.photos.find((p) => (trip.extras || []).some((x) => x.partId === part.id && x.id === p.extraId));
};

// ---------- the photo inbox on a trip page (only you see it): add lots of photos now, sort them into places or sections whenever ----------
const inboxHtml = (list) => `<section class="inbox"><div class="toolbar"><button type="button" id="inAdd" class="primary">+ Add photos</button>${list.length ? '<button type="button" id="inAll" class="small">Select all</button><button type="button" id="inMove" class="small primary" disabled>Move to…</button><button type="button" id="inDel" class="small danger" disabled>Delete</button><span class="meta" id="inCount"></span>' : ''}</div>
  <p class="hint">${list.length ? 'Photos waiting to be sorted. Tap photos to pick them, then “Move to…” a place or section. Only you see this.' : 'Add lots of photos here now, and sort them into places or sections whenever you like. Only you see this.'}</p>
  ${list.length ? `<div class="inbox-grid">${list.map((p) => `<button type="button" class="inb${p.video ? ' isvid' : ''}" data-id="${p.id}" aria-pressed="false"><img src="${thumbUrl(p)}" loading="lazy" alt=""><span class="inb-ck">✓</span><span class="inb-open" data-open="${p.id}" title="View larger">⤢</span></button>`).join('')}</div>` : ''}</section>`;

function mountInbox(trip, list) {
  const root = $('.inbox');
  if (!root) return;
  $('#inAdd').onclick = () => pickPhotos(trip, null, null);
  if (!list.length) return;
  const sel = new Set();
  const sync = () => {
    root.querySelectorAll('.inb').forEach((b) => { const on = sel.has(b.dataset.id); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $('#inMove').disabled = $('#inDel').disabled = !sel.size;
    $('#inCount').textContent = sel.size ? `${sel.size} selected` : '';
    $('#inAll').textContent = sel.size === list.length ? 'Select none' : 'Select all';
  };
  root.querySelector('.inbox-grid').addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { lightbox(list, list.findIndex((p) => p.id === o.dataset.open), trip); return; }
    const b = e.target.closest('.inb');
    if (!b) return;
    if (sel.has(b.dataset.id)) sel.delete(b.dataset.id); else sel.add(b.dataset.id);
    sync();
  });
  $('#inAll').onclick = () => { if (sel.size === list.length) sel.clear(); else list.forEach((p) => sel.add(p.id)); sync(); };
  $('#inDel').onclick = async () => {
    if (!confirm(`Delete ${sel.size} photo${sel.size > 1 ? 's' : ''} for good?`)) return;
    try { for (const id of [...sel]) await api(`/api/trips/${trip.id}/photos/${id}`, { method: 'DELETE' }); } catch (err) { toast(err.message); }
    await refresh(); route();
  };
  $('#inMove').onclick = () => {
    const ids = [...sel], dest = tripMoveOpts(trip, null).places;
    const m = modal(`<h2>Move ${ids.length} photo${ids.length > 1 ? 's' : ''} to…</h2>
      <div class="movelist">${dest.map((d, i) => `<button type="button" data-i="${i}">${esc(d.name)}</button>`).join('')}<button type="button" data-new="1">+ New section…</button></div>
      <div class="btns"><button type="button" data-close>Cancel</button></div>`);
    m.el.querySelector('.movelist').addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      try {
        let toId, name;
        if (b.dataset.new) {
          name = (prompt('Name of the new section (e.g. Food):') || '').trim();
          if (!name) return;
          toId = (await api(`/api/trips/${trip.id}/extras`, { method: 'POST', json: { title: name } })).id;
        } else { const d = dest[Number(b.dataset.i)]; toId = d.id; name = d.name; }
        await api(`/api/trips/${trip.id}/sort-photos`, { method: 'PUT', json: { photoIds: ids, toId } });
        m.close(); await refresh(); route(); toast(`Moved to ${name}`);
      } catch (err) { toast(err.message); }
    });
  };
}

function renderTrip(id) {
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) { $('#app').innerHTML = '<div class="wrap"><div class="empty">Trip not found. <a href="#/travels">Back to all trips</a></div></div>'; return; }
  const parts = trip.parts || [];
  const inAPart = (o) => parts.some((x) => x.id === o.partId);
  const places = sortedPlaces(trip);
  const loose = places.filter((p) => !inAPart(p)); // stops that aren't in a part (all of them, on a trip without parts)
  const c = coverOf(trip);
  const ad = state.admin;
  const extras = (trip.extras || []).filter((x) => !inAPart(x)).map((x) => ({ x, ...extraBlock(trip, x) }));
  const inbox = ad ? trip.photos.filter((p) => !p.placeId && !p.extraId) : []; // photos not in any place or section yet

  $('#app').innerHTML = `
    <div class="wrap">
      <a class="back" href="#/travels">← All trips</a>
      ${splitHead(trip.title, fmtRange(trip.startDate, trip.endDate), c,
        trip.summary ? `<p class="summary">${esc(trip.summary)}</p>` : (ad ? '<p class="meta" style="margin-top:14px">No description yet — click “Edit trip” to write about it.</p>' : ''))}
      ${ad ? `<div class="toolbar"><button id="editTrip">Edit trip</button><button id="addPlace" class="primary">+ Add place</button><button id="addPart" title="A part you click into, with its own places and sections, e.g. one country of a bigger trip">+ Add a part (e.g. Japan)</button><button id="tripCover">Cover photo</button><button id="delTrip" class="danger">Delete trip</button></div>` : ''}
      ${ad ? inboxHtml(inbox) : ''}
      ${places.length ? '<div id="map" class="map small"></div>' : ''}
      ${parts.length ? `<div class="section-head"><h2>Where we went</h2></div>
        <div class="pcards">${parts.map((part) => {
          const pc = partCover(trip, part), n = places.filter((p) => p.partId === part.id).length;
          return `<div class="pcardwrap"><a class="pcard" href="#/trip/${trip.id}/part/${part.id}">
            <div class="pimg zcov" ${pc ? `style="${zcov(pc, ownPartCover(trip, part) ? part.cropTile : null)}"` : ''}></div>
            <div class="pbody"><h3>${esc(part.title)}</h3><div class="meta">${n} ${n === 1 ? 'place' : 'places'}</div></div></a>
            ${ad ? `<button type="button" class="tile-edit partcov" data-part="${part.id}" title="Change this part’s cover photo" aria-label="Change the cover photo of ${esc(part.title)}">✎</button>` : ''}</div>`;
        }).join('')}</div>` : ''}
      ${loose.length || !parts.length ? `<div class="section-head"><h2>${parts.length ? 'More stops' : 'Where we went'}</h2></div>
        ${loose.length ? placeCardsHtml(trip, loose) : `<div class="empty">No places added yet.${ad ? ' Click “+ Add place” to drop your first pin.' : ''}</div>`}` : ''}
      ${extras.map((x) => x.html).join('')}
      ${ad ? '<div class="toolbar" style="margin-top:26px"><button id="addExtra" class="small">+ Add a section to this trip (e.g. Food)</button></div>' : ''}
    </div>`;

  const hp = $('#headPhoto');
  if (hp) hp.onclick = () => lightbox([c], 0, trip);
  mountTripMap(trip, places, !parts.length);
  mountPlaceMover(trip, $('.pbox'), null);
  mountPlaceSorter(trip, $('.pbox'));
  document.querySelectorAll('.partcov').forEach((b) => b.onclick = () => partCoverModal(trip, parts.find((x) => x.id === b.dataset.part)));
  extras.forEach(({ x, mount }) => mount($(`.extra[data-extra="${x.id}"]`)));
  if (!ad) return;
  mountInbox(trip, inbox);
  $('#addExtra').onclick = () => extraModal(trip);
  $('#editTrip').onclick = () => tripModal(trip);
  $('#addPlace').onclick = () => placeModal(trip);
  $('#addPart').onclick = () => partModal(trip);
  $('#tripCover').onclick = () => coverModal(trip);
  $('#delTrip').onclick = async () => {
    const left = [[trip.parts, 'part'], [trip.places, 'place'], [trip.extras, 'section'], [trip.photos, 'photo']].filter(([l]) => l && l.length).map(([l, w]) => `${l.length} ${w}${l.length === 1 ? '' : 's'}`).join(', ');
    if (left) { alert(`“${trip.title}” still has ${left} in it. Delete those first, then you can delete the trip.`); return; }
    if (!confirm(`Are you sure you want to delete “${trip.title}”? This can’t be undone.`)) return;
    try { await api(`/api/trips/${trip.id}`, { method: 'DELETE' }); await refresh(); location.hash = '#/travels'; } catch (err) { toast(err.message); }
  };
}

// One part of a trip (e.g. Japan): its own stops, map and extra sections like Food.
function renderPart(tripId, partId) {
  const trip = state.trips.find((t) => t.id === tripId);
  const part = trip && (trip.parts || []).find((x) => x.id === partId);
  if (!part) { $('#app').innerHTML = '<div class="wrap"><div class="empty">Not found. <a href="#/travels">Back to all trips</a></div></div>'; return; }
  const places = sortedPlaces(trip).filter((p) => p.partId === part.id);
  const extras = (trip.extras || []).filter((x) => x.partId === part.id).map((x) => ({ x, ...extraBlock(trip, x) }));
  const ad = state.admin;

  $('#app').innerHTML = `
    <div class="wrap">
      <a class="back" href="#/trip/${trip.id}">← ${esc(trip.title)}</a>
      <h1 class="place-title" style="margin-top:14px">${esc(part.title)}</h1>
      ${ad ? `<div class="toolbar"><button id="addPlace" class="primary">+ Add place</button><button id="addExtra">+ Add a section (e.g. Food)</button><button id="renPart">Rename</button><button id="partCover">Cover photo</button><button id="delPart" class="danger">Delete this part</button></div>` : ''}
      ${places.length ? '<div id="map" class="map small"></div>' : ''}
      <div class="section-head"><h2>Where we went</h2></div>
      ${places.length ? placeCardsHtml(trip, places) : `<div class="empty">No places here yet.${ad ? ' Click “+ Add place”.' : ''}</div>`}
      ${extras.map((x) => x.html).join('')}
    </div>`;

  mountTripMap(trip, places, true);
  mountPlaceMover(trip, $('.pbox'), part.id);
  mountPlaceSorter(trip, $('.pbox'));
  extras.forEach(({ x, mount }) => mount($(`.extra[data-extra="${x.id}"]`)));
  if (!ad) return;
  $('#addPlace').onclick = () => placeModal(trip, null, part.id);
  $('#addExtra').onclick = () => extraModal(trip, null, part.id);
  $('#renPart').onclick = () => partModal(trip, part);
  $('#partCover').onclick = () => partCoverModal(trip, part);
  $('#delPart').onclick = async () => {
    if (!confirm(`Delete the part “${part.title}”? Its places and sections move back onto the trip page (nothing is deleted).`)) return;
    try { await api(`/api/trips/${trip.id}/parts/${part.id}`, { method: 'DELETE' }); await refresh(); location.hash = `#/trip/${trip.id}`; } catch (err) { toast(err.message); }
  };
}

// Add or rename a part of a trip.
function partModal(trip, part) {
  const m = modal(`<h2>${part ? 'Rename this part' : 'New part of this trip'}</h2><form>
    <label>Name<input name="title" maxlength="60" required value="${esc(part ? part.title : '')}" placeholder="e.g. Japan"></label>
    ${part ? '' : '<p class="hint">A part is something you click into, with its own places and sections (like Food). Handy for a trip to several countries. After adding it, open it to add places, or edit an existing place and choose this part.</p>'}
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`);
  m.el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const title = new FormData(e.target).get('title').trim();
    try {
      if (part) await api(`/api/trips/${trip.id}/parts/${part.id}`, { method: 'PUT', json: { title } });
      else await api(`/api/trips/${trip.id}/parts`, { method: 'POST', json: { title } });
      m.close(); await refresh(); route();
    } catch (err) { $('.error', m.el).textContent = err.message; }
  };
}

// The "which part?" drop-down used in the place and section forms (only when the trip has parts).
const partSelect = (trip, current) => ((trip.parts || []).length
  ? `<label>Part of the trip<select name="partId"><option value="">The whole trip (no part)</option>${trip.parts.map((x) => `<option value="${x.id}" ${x.id === current ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label>` : '');

// ---------- how a gallery's photos are arranged (a place's photos, or an entry's) ----------
// place.layout = { sections: [{ id, title, text, items: [{ photoId, w, h, crop }] }] }  (w, h = tile size in grid squares, 1-3)
// Photos with no saved position (new uploads) join the end of the last section, so nothing is ever lost.
function normalizedLayout(place, photos) {
  const byId = new Map(photos.map((p) => [p.id, p]));
  const used = new Set();
  const sections = ((place.layout && place.layout.sections) || []).map((s) => ({
    id: s.id, title: s.title || '', text: s.text || '', level: s.level === 2 ? 2 : 1, textOnly: !!s.textOnly,
    items: s.textOnly ? [] : s.items.filter((i) => i.textId || (byId.has(i.photoId) && !used.has(i.photoId) && used.add(i.photoId)))
      .map((i) => (i.textId ? { textId: i.textId, text: i.text || '', w: i.w || 2, h: i.h || 1 } : { photoId: i.photoId, w: i.w || 1, h: i.h || 1, crop: i.crop || null, zoom: i.zoom || 1 })),
  }));
  const loose = photos.filter((p) => !used.has(p.id));
  let host = [...sections].reverse().find((s) => !s.textOnly);
  if (!host && (loose.length || !sections.length)) { host = { id: 'main-section', title: '', text: '', level: 1, textOnly: false, items: [] }; sections.push(host); }
  if (host) host.items.push(...loose.map((p) => ({ photoId: p.id, w: 1, h: 1, crop: null })));
  return { sections };
}

// Drag the photo inside the frame to choose what its tile shows (same idea as the cover photo crop).
// How big a photo is drawn inside a frame (fw x fh) at a zoom: 1 = fills the frame (cover), below 1 = smaller, so more of the photo shows.
// Returned as CSS background-size percentages of the frame; 'cover' when the photo's own size isn't known.
function zoomSize(fw, fh, nw, nh, z) {
  if (!fw || !fh || !nw || !nh) return 'cover';
  const k = Math.max(fw / nw, fh / nh) * z; // photo pixels -> frame pixels
  return `${(nw * k / fw) * 100}% ${(nh * k / fh) * 100}%`;
}
const photoDims = (p) => (p.width && p.height ? (p.rotate === 90 || p.rotate === 270 ? [p.height, p.width] : [p.width, p.height]) : [0, 0]);

// Drag the photo to choose what a tile shows, and zoom in or out to see more or less of it.
function tileCropModal(photo, item, picEl, onSave) {
  const ratio = (picEl.clientWidth / picEl.clientHeight) || 1.25;
  const crop = item.crop ? { ...item.crop } : { x: 50, y: 50 };
  let zoom = item.zoom || 1;
  const m = modal(`<h2>Adjust the crop and zoom</h2>
    <p class="hint">Drag the photo to choose what shows in this tile, and use the slider to zoom in or out. The frame is the same shape as the tile.</p>
    <div class="crop-frame tilecrop zpic" style="aspect-ratio:${ratio};width:min(100%, ${ratio >= 1 ? 360 : 240}px)"></div>
    <div class="zoomrow"><span>Fill</span><input type="range" id="tcZoom" min="1" max="3" step="0.05" value="${zoom}" aria-label="Zoom"><span>Zoom in</span><b id="tcZoomVal"></b></div>
    <div class="btns"><button type="button" id="tcReset" class="small" style="margin-right:auto">Reset</button><button type="button" data-close>Cancel</button><button class="primary" id="tcSave">Save</button></div>`);
  const f = m.el.querySelector('.crop-frame');
  const img = new Image();
  const dims = () => (img.naturalWidth ? [img.naturalWidth, img.naturalHeight] : photoDims(photo)); // the picture as shown (already turned)
  f.style.setProperty('--img', `url('${photoUrl(photo)}')`);
  const paint = () => {
    const [nw, nh] = dims();
    f.style.setProperty('--pos', `${crop.x}% ${crop.y}%`);
    f.style.setProperty('--bs', zoomSize(f.clientWidth, f.clientHeight, nw, nh, zoom));
    $('#tcZoom', m.el).value = zoom;
    $('#tcZoomVal', m.el).textContent = `${Math.round(zoom * 100)}%`;
  };
  img.onload = paint;
  img.src = photoUrl(photo);
  paint();
  f.addEventListener('pointerdown', (e) => {
    const [nw, nh] = dims();
    if (!nw) return;
    e.preventDefault();
    try { f.setPointerCapture(e.pointerId); } catch { /* fine without capture */ }
    const fw = f.clientWidth, fh = f.clientHeight, k = Math.max(fw / nw, fh / nh) * zoom;
    // how far the photo is bigger (+) or smaller (-) than the frame each way; dragging the photo moves the crop point the other way when it overhangs
    const dx = nw * k - fw, dy = nh * k - fh;
    const start = { x: e.clientX, y: e.clientY, cx: crop.x, cy: crop.y };
    f.classList.add('drag');
    const move = (ev) => {
      if (Math.abs(dx) > 0.5) crop.x = Math.min(100, Math.max(0, start.cx - ((ev.clientX - start.x) / dx) * 100));
      if (Math.abs(dy) > 0.5) crop.y = Math.min(100, Math.max(0, start.cy - ((ev.clientY - start.y) / dy) * 100));
      paint();
    };
    const up = () => { f.classList.remove('drag'); f.removeEventListener('pointermove', move); f.removeEventListener('pointerup', up); f.removeEventListener('pointercancel', up); };
    f.addEventListener('pointermove', move); f.addEventListener('pointerup', up); f.addEventListener('pointercancel', up);
  });
  $('#tcZoom', m.el).oninput = (e) => { zoom = Number(e.target.value); paint(); };
  $('#tcReset', m.el).onclick = () => { crop.x = 50; crop.y = 50; zoom = 1; paint(); };
  $('#tcSave', m.el).onclick = () => {
    item.crop = { x: Math.round(crop.x * 10) / 10, y: Math.round(crop.y * 10) / 10 };
    item.zoom = Math.round(zoom * 100) / 100;
    onSave(); m.close();
  };
}

// Bold and italics in text boxes: **bold** and *italic*, plus links (the words are escaped first, so nothing else can sneak in).
// Lines that start with "- " (or "• ") become a bulleted list.
// Links: [words](https://…) shows the words as a link; a bare https://… address is a link too. Links open in a new tab.
const richLine = (s) => {
  const links = [];
  const keep = (href, label) => { links.push(`<a href="${href}" target="_blank" rel="noopener">${label}</a>`); return `\u0000${links.length - 1}\u0000`; };
  let h = esc(s)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, href) => keep(href, label))
    .replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (href) => keep(href, href.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)));
  h = h.replace(/\*\*(\s*)(\S(?:.*?\S)?)(\s*)\*\*/g, '$1<strong>$2</strong>$3').replace(/\*(\s*)(\S(?:[^*\n]*?\S)?)(\s*)\*/g, '$1<em>$2</em>$3');
  return h.replace(/\u0000(\d+)\u0000/g, (m, i) => links[i]);
};
function rich(s) {
  let html = '', text = [], list = [];
  const flushText = () => { if (text.length) { html += text.join('\n'); text = []; } };
  const flushList = () => { if (list.length) { html += `<ul>${list.map((l) => `<li>${l}</li>`).join('')}</ul>`; list = []; } };
  for (const line of String(s || '').split('\n')) {
    const b = /^\s*[-•]\s+(.*\S.*)$/.exec(line);
    if (b) { flushText(); list.push(richLine(b[1])); } else { flushList(); text.push(richLine(line)); }
  }
  flushText(); flushList();
  return html;
}
// A small B / I / bullets bar above a textarea: wraps the selected words (or Ctrl+B / Ctrl+I); the bullet button turns the selected lines into a list.
function attachFmt(ta) {
  const bar = document.createElement('div');
  bar.className = 'fmtbar';
  bar.innerHTML = '<button type="button" data-m="**" title="Bold (Ctrl+B)"><b>B</b></button><button type="button" data-m="*" title="Italic (Ctrl+I)"><i>I</i></button><button type="button" data-bullets title="Bullet points: turns the selected lines into a list">• List</button><span class="hint">Select words, then press B or I</span>';
  ta.parentNode.insertBefore(bar, ta);
  const bullets = () => {
    const v = ta.value, a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let b = v.indexOf('\n', ta.selectionEnd); if (b < 0) b = v.length;
    const lines = v.slice(a, b).split('\n');
    const all = lines.every((l) => /^\s*[-•]\s/.test(l) || !l.trim());
    const out = lines.map((l) => (!l.trim() ? l : all ? l.replace(/^(\s*)[-•]\s/, '$1') : /^\s*[-•]\s/.test(l) ? l : '- ' + l));
    ta.value = v.slice(0, a) + out.join('\n') + v.slice(b);
    ta.focus(); ta.setSelectionRange(a, a + out.join('\n').length);
  };
  ta.addEventListener('keydown', (e) => { // Enter on a bullet line starts the next bullet; Enter on an empty bullet ends the list
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || ta.selectionStart !== ta.selectionEnd) return;
    const v = ta.value, pos = ta.selectionStart, a = v.lastIndexOf('\n', pos - 1) + 1;
    const m = /^(\s*)([-•])\s(.*)$/.exec(v.slice(a, pos));
    if (!m) return;
    e.preventDefault();
    if (!m[3].trim()) { ta.value = v.slice(0, a) + v.slice(pos); ta.setSelectionRange(a, a); return; }
    const ins = `\n${m[1]}${m[2]} `;
    ta.value = v.slice(0, pos) + ins + v.slice(pos);
    ta.setSelectionRange(pos + ins.length, pos + ins.length);
  });
  const wrap = (mark) => {
    let a = ta.selectionStart, b = ta.selectionEnd;
    const v = ta.value;
    while (a < b && /\s/.test(v[a])) a++; // double-clicking a word also selects the space after it: keep the spaces outside the marks
    while (b > a && /\s/.test(v[b - 1])) b--;
    ta.value = v.slice(0, a) + mark + v.slice(a, b) + mark + v.slice(b);
    ta.focus();
    if (a === b) ta.setSelectionRange(a + mark.length, a + mark.length); else ta.setSelectionRange(a, b + mark.length * 2);
  };
  bar.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection when clicking the buttons
  bar.addEventListener('click', (e) => {
    if (e.target.closest('[data-bullets]')) return bullets();
    const b = e.target.closest('[data-m]'); if (b) wrap(b.dataset.m);
  });
  ta.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'b' || k === 'i') { e.preventDefault(); wrap(k === 'b' ? '**' : '*'); }
  });
}

// A section = a title, some text and its own grid of photos. (The title is optional when editing, so a heading can be removed.)
function sectionModal(sec, onSave, kind = {}) {
  const textOnly = sec ? sec.textOnly : !!kind.textOnly, level = sec ? sec.level : kind.level || 1;
  const what = textOnly ? 'text block' : level === 2 ? 'sub-section' : 'section';
  const m = modal(`<h2>${sec ? 'Edit' : 'New'} ${what}</h2><form>
    <label>Title${textOnly ? ' <span class="hint">(optional)</span>' : ''}<input name="title" maxlength="120" ${sec || textOnly ? '' : 'required'} value="${esc(sec ? sec.title : '')}" placeholder="e.g. Ramen and back alleys"></label>
    <label>Text ${textOnly ? '' : '<span class="hint">(optional)</span>'}<textarea name="text" maxlength="5000" ${textOnly && !sec ? 'required' : ''} placeholder="A few lines about this part of the day…">${esc(sec ? sec.text : '')}</textarea></label>
    <label class="check"><input type="checkbox" name="sub" ${level === 2 ? 'checked' : ''}> This is a sub-section (smaller heading, indented under the section above)</label>
    <div class="btns"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`);
  attachFmt(m.el.querySelector('textarea'));
  m.el.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    m.close();
    onSave({ title: f.title.trim(), text: f.text.trim(), level: f.sub ? 2 : 1, textOnly });
  };
}

// Move all the ticked tiles (photos and text boxes) to the end of one section, keeping their order.
// "Another place in this trip" choices for the move dialogs (a place page passes o.places and o.moveItems).
const otherPlacesHtml = (o) => (o && o.places && o.places.length
  ? `<h3 class="movehead">Another place in this trip</h3><div class="movelist">${o.places.map((p) => `<button type="button" data-p="${p.id}">${esc(p.name)}</button>`).join('')}</div>` : '');
// take the ticked tiles out of their sections and hand them back in order
function takeItems(secs, keys) {
  const moving = [];
  secs.forEach((sec) => { sec.items = sec.items.filter((it) => { if (keys.has(it.photoId || it.textId)) { moving.push(it); return false; } return true; }); });
  return moving;
}
function moveManyModal(layout, keys, onDone, o) {
  const secs = layout.sections;
  const m = modal(`<h2>Move ${keys.size} item${keys.size === 1 ? '' : 's'} to…</h2>
    <div class="movelist">${secs.map((x, i) => (x.textOnly ? '' : `<button type="button" data-i="${i}">${esc(x.title || (i === 0 ? 'The top (no title)' : 'Untitled section'))}</button>`)).join('')}</div>
    ${otherPlacesHtml(o)}
    <div class="btns"><button type="button" data-close>Cancel</button></div>`);
  m.el.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => {
    const moving = takeItems(secs, keys);
    secs[Number(b.dataset.i)].items.push(...moving);
    m.close();
    onDone();
  });
  m.el.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
    const moving = takeItems(secs, keys);
    m.close();
    o.moveItems(secs, moving, b.dataset.p).catch((err) => { toast(err.message); onDone(); });
  });
}

// Which other place of the trip should a whole section move to?
function placePickModal(places, sec, onPick) {
  const n = sec.items.filter((i) => i.photoId).length;
  const m = modal(`<h2>Move ${sec.title ? '“' + esc(sec.title) + '”' : 'this section'} to…</h2>
    <p class="hint">The section moves with its ${n} photo${n === 1 ? '' : 's'} and text boxes. Stops are in the same trip.</p>
    <div class="movelist">${places.map((p) => `<button type="button" data-id="${p.id}">${esc(p.name)}</button>`).join('')}</div>
    <div class="btns"><button type="button" data-close>Cancel</button></div>`);
  m.el.querySelectorAll('[data-id]').forEach((b) => b.onclick = () => { m.close(); onPick(b.dataset.id); });
}

// A small text box in a photo grid: you can drag it, resize it and move it between sections like a photo.
function textBoxModal(item, onSave) {
  const m = modal(`<h2>${item ? 'Edit text box' : 'New text box'}</h2><form>
    <label>Text<textarea name="text" required maxlength="2000" style="min-height:140px" placeholder="A few words that sit between the photos…  (**bold**, *italic*)">${esc(item ? item.text : '')}</textarea></label>
    <p class="hint">After adding it, drag it to where you want it, and drag its edges to make it bigger or smaller.</p>
    <div class="btns"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`);
  attachFmt(m.el.querySelector('textarea'));
  m.el.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const text = new FormData(e.target).get('text').trim();
    if (!text) return;
    m.close();
    onSave(text);
  };
}

// What to add: a section with photos, a block of text only, or a sub-section.
function addChooser(onPick) {
  const m = modal(`<h2>Add…</h2><div class="movelist">
    <button type="button" data-k="photos">A section with photos <span class="hint">(title, text and a photo grid)</span></button>
    <button type="button" data-k="text">A text block <span class="hint">(just words, no photos)</span></button>
    <button type="button" data-k="sub">A sub-section <span class="hint">(a smaller heading under a section)</span></button></div>
    <div class="btns"><button type="button" data-close>Cancel</button></div>`);
  m.el.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => {
    m.close();
    onPick(b.dataset.k === 'text' ? { textOnly: true } : b.dataset.k === 'sub' ? { level: 2 } : {});
  });
}

// Move one photo to the end of another section (the button for phones, where dragging is harder).
function moveModal(layout, photoId, onDone, o) {
  const secs = layout.sections;
  const cur = secs.findIndex((x) => x.items.some((i) => (i.photoId || i.textId) === photoId));
  const m = modal(`<h2>Move this photo to…</h2>
    <div class="movelist">${secs.map((x, i) => x.textOnly ? '' : `<button type="button" data-i="${i}" ${i === cur ? 'disabled' : ''}>${esc(x.title || (i === 0 ? 'The top (no title)' : 'Untitled section'))}${i === cur ? ' · where it is now' : ''}</button>`).join('')}</div>
    ${otherPlacesHtml(o)}
    <div class="btns"><button type="button" data-close>Cancel</button></div>`);
  m.el.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => {
    const at = secs[cur].items.findIndex((i) => (i.photoId || i.textId) === photoId);
    const [item] = secs[cur].items.splice(at, 1);
    secs[Number(b.dataset.i)].items.push(item);
    m.close();
    onDone();
  });
  m.el.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
    const moving = takeItems(secs, new Set([photoId]));
    m.close();
    o.moveItems(secs, moving, b.dataset.p).catch((err) => { toast(err.message); onDone(); });
  });
}

// ---------- the photo gallery: used by place pages and by the pages of the extra sections ----------
// o = { owner (the place or entry that stores .layout), photos, layoutUrl, captionBase (url of the photos list), openPhoto(list, index) }
function makeGallery(o) {
  const ad = state.admin, owner = o.owner, photos = o.photos;
  const layout = normalizedLayout(owner, photos);
  const photoOf = new Map(photos.map((p) => [p.id, p]));
  const flatPhotos = () => layout.sections.flatMap((s) => s.items.filter((i) => i.photoId).map((i) => photoOf.get(i.photoId)));
  const tileSrc = (p, it) => cdn(p, `f_auto,q_auto,${(it.zoom || 1) > 2.2 ? 'w_1800' : it.w * it.h > 1 || (it.zoom || 1) > 1.4 ? 'w_1200' : 'w_640'},c_limit`);
  // the picture of a tile: its address, where it is cropped and how far it is zoomed (CSS variables, see .zpic)
  const paintTile = (tile, it) => {
    const pic = tile.querySelector('.tpic');
    if (!pic) return;
    const ph = photoOf.get(it.photoId), [nw, nh] = photoDims(ph);
    pic.style.setProperty('--img', `url('${tileSrc(ph, it)}')`);
    pic.style.setProperty('--pos', posCss(it.crop));
    pic.style.setProperty('--bs', (it.zoom || 1) === 1 ? 'cover' : zoomSize(pic.clientWidth, pic.clientHeight, nw, nh, it.zoom));
  };
  const capHtml = (p) => (ad
    ? `<figcaption class="cap ed" data-cap="${p.id}" tabindex="0" title="Click to edit the caption">${p.caption ? esc(p.caption) : '<span class="ph">Add a caption</span>'}</figcaption>`
    : `<figcaption class="cap" title="${esc(p.caption)}">${esc(p.caption)}</figcaption>`);
  const hasMove = () => layout.sections.filter((x) => !x.textOnly).length > 1 || !!(o.places && o.places.length);
  const handles = '<span class="rz-edge rz-r" title="Drag to make this wider or narrower"></span><span class="rz-edge rz-b" title="Drag to make this taller or shorter"></span><span class="rz" title="Drag to resize both ways"></span>';
  const textTileHtml = (it) => `<figure class="ptile ttext w${it.w} h${it.h}" data-photo="${it.textId}">
      <div class="ttext-body">${rich(it.text)}</div>
      ${ad ? (hasMove() ? '<button type="button" class="tmove" title="Move to another section" aria-label="Move to another section">⇄</button>' : '') + '<button type="button" class="tedit" title="Edit this text" aria-label="Edit this text">✎</button><button type="button" class="tdel" title="Delete this text box" aria-label="Delete this text box">✕</button>' + handles : ''}</figure>`;
  const tileHtml = (it) => {
    if (it.textId) return textTileHtml(it);
    const p = photoOf.get(it.photoId);
    return `<figure class="ptile w${it.w} h${it.h}${p.video ? ' isvid' : ''}" data-photo="${p.id}">
      <div class="tpic zpic" role="button" tabindex="0" aria-label="${p.video ? 'Play video' : 'Open photo'}" style="--img:url('${tileSrc(p, it)}');--pos:${posCss(it.crop)}"></div>
      ${ad ? (hasMove() ? '<button type="button" class="tmove" title="Move to another section" aria-label="Move to another section">⇄</button>' : '') + (p.video ? '' : '<button type="button" class="trot" title="Turn this photo a quarter turn" aria-label="Rotate the photo">⟳</button>') + '<button type="button" class="tcrop" title="Change what shows in this tile" aria-label="Adjust the crop">✂</button><span class="rz-edge rz-r" title="Drag to make this photo wider or narrower"></span><span class="rz-edge rz-b" title="Drag to make this photo taller or shorter"></span><span class="rz" title="Drag to resize both ways"></span>' : ''}
      ${capHtml(p)}</figure>`;
  };
  const sectionHtml = (sec, si) => {
    const heading = sec.title ? `<h${sec.level === 2 ? 3 : 2} class="psec-title">${esc(sec.title)}</h${sec.level === 2 ? 3 : 2}>` : '';
    const text = sec.text ? `<div class="psec-text">${rich(sec.text)}</div>` : '';
    const tools = `<div class="psec-tools">
        <button type="button" class="small" data-sec="edit" title="Rename this section or change its text">✎ Edit</button>
        <button type="button" class="small" data-sec="up" ${si === 0 ? 'disabled' : ''} title="Move this section up">↑</button>
        <button type="button" class="small" data-sec="down" ${si === layout.sections.length - 1 ? 'disabled' : ''} title="Move this section down">↓</button>
        ${sec.textOnly ? '' : '<button type="button" class="small" data-sec="textbox" title="Add a small text box in this section\'s photo grid">+ Text box</button>'}
        <button type="button" class="small" data-sec="add" title="Add a section, text block or sub-section below this one">+ Add below</button>
        ${o.places && o.places.length ? '<button type="button" class="small" data-sec="toplace" title="Move this section, with its photos, to another place of this trip">⇢ To another place</button>' : ''}
        ${layout.sections.length > 1 ? '<button type="button" class="small danger" data-sec="del" title="Remove this section (its photos move to the section next to it)">✕ Remove</button>' : ''}</div>`;
    const head = ad
      ? `<div class="psec-head"><div class="psec-meta">${heading || '<span class="psec-untitled">Untitled section</span>'}${text}</div>${tools}</div>`
      : heading + text;
    const noCaps = !ad && !sec.items.some((i) => i.photoId && photoOf.get(i.photoId).caption);
    if (!ad && !sec.title && !sec.text && !sec.items.length) return '';
    const grid = !sec.textOnly && (sec.items.length || ad)
      ? `<div class="pgrid-wrap"><div class="pgrid${noCaps ? ' nocap' : ''}${sec.items.length ? '' : ' empty'}" data-section="${sec.id}">${sec.items.map(tileHtml).join('')}</div></div>`
      : '';
    return `<section class="psec${sec.level === 2 ? ' sub' : ''}${sec.textOnly ? ' textonly' : ''}">${head}${grid}</section>`;
  };
  const selbar = ad ? `<div class="selbar" hidden><span class="selcount">0 selected</span><button type="button" class="small primary selMove" disabled>Move to…</button><button type="button" class="small selAll">Select all</button><button type="button" class="small selDone">Done</button></div>` : '';
  const html = `<div class="gal">${ad && photos.length ? '<div class="toolbar"><button type="button" class="small selToggle" title="Pick several photos, then move them to a section in one go">☑ Select photos</button></div>' : ''}${selbar}${ad ? '<p class="hint grid-hint">Drag a photo to move it · drag its right edge to make it wider or narrower, its bottom edge for taller or shorter, or the corner for both · ✂ changes what shows in the tile</p>' : ''}${layout.sections.map(sectionHtml).join('')}${ad ? `<div class="toolbar">${o.addPhotos ? '<button class="small primary addPhotos">+ Add photos</button>' : ''}<button class="small primary addSection">+ Add section or text</button></div>` : ''}</div>`;

  // `root` = the element the gallery was drawn into
  function mount(root) {
    const all = (sel) => root.querySelectorAll(sel);
    layout.sections.forEach((sec) => sec.items.forEach((it) => { // zoomed tiles need their size measured once they are on the page
      if (it.photoId && (it.zoom || 1) !== 1) { const tile = root.querySelector(`.ptile[data-photo="${it.photoId}"]`); if (tile) paintTile(tile, it); }
    }));
    // each row of a grid gets room for the longest caption under its photos (nothing is cut off) and none when it has no captions
    const fitCaps = () => all('.pgrid:not(.nocap)').forEach((g) => {
      const tiles = [...g.querySelectorAll('.ptile')];
      g.style.gridTemplateRows = '';
      g.style.setProperty('--capH', '0px'); // measure with no caption room: every row is exactly the photo height
      tiles.forEach((t) => t.style.removeProperty('--capH'));
      const cs = getComputedStyle(g), rowH = parseFloat(cs.gridAutoRows), gap = parseFloat(cs.rowGap) || 0;
      if (!tiles.length || !(rowH > 0)) return;
      const top = g.getBoundingClientRect().top, extra = [], ends = [];
      tiles.forEach((t) => {
        const row = Math.round((t.getBoundingClientRect().top - top) / (rowH + gap));
        const end = row + (Number((t.className.match(/\bh(\d)\b/) || [])[1]) || 1) - 1;
        const c = t.querySelector('.cap');
        let need = 0;
        if (c) { c.style.height = 'auto'; need = c.offsetHeight ? Math.ceil(c.offsetHeight) + 2 : 0; c.style.height = ''; }
        ends.push(end);
        extra[end] = Math.max(extra[end] || 0, need);
      });
      tiles.forEach((t, i) => t.style.setProperty('--capH', `${extra[ends[i]] || 0}px`));
      g.style.gridTemplateRows = Array.from({ length: Math.max(...ends) + 1 }, (_, r) => `${rowH + (extra[r] || 0)}px`).join(' ');
    });
    fitCaps();
    const onResize = () => { if (root.isConnected) fitCaps(); else window.removeEventListener('resize', onResize); };
    window.addEventListener('resize', onResize);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => root.isConnected && fitCaps());
    const openPhoto = (tile) => { // the viewer goes through the photos of the tile's own section only
      const sec = layout.sections.find((s) => s.id === tile.closest('.pgrid')?.dataset.section);
      const flat = sec ? sec.items.filter((it) => it.photoId).map((it) => photoOf.get(it.photoId)).filter(Boolean) : flatPhotos(); o.openPhoto(flat, Math.max(0, flat.findIndex((p) => p.id === tile.dataset.photo))); };
    all('.pgrid .ptile').forEach((tile) => {
      const pic = tile.querySelector('.tpic');
      if (!pic) return; // a text box
      pic.onclick = () => openPhoto(tile);
      pic.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPhoto(tile); } };
    });
    if (!ad) return;

    // ---- selecting several photos to move them together ----
    const gal = root.querySelector('.gal');
    const bar = gal.querySelector('.selbar');
    let selecting = false;
    const picked = new Set();
    const sortables = [];
    const refreshBar = () => {
      bar.querySelector('.selcount').textContent = `${picked.size} selected`;
      bar.querySelector('.selMove').disabled = !picked.size;
    };
    const setSelecting = (on) => {
      selecting = on;
      gal.classList.toggle('selecting', on);
      bar.hidden = !on;
      const tg = gal.querySelector('.selToggle'); if (tg) tg.hidden = on;
      sortables.forEach((sb) => sb.option('disabled', on));
      if (!on) { picked.clear(); gal.querySelectorAll('.ptile.picked').forEach((t) => t.classList.remove('picked')); }
      refreshBar();
    };
    const tg0 = gal.querySelector('.selToggle'); if (tg0) tg0.onclick = () => setSelecting(true);
    bar.querySelector('.selDone').onclick = () => setSelecting(false);
    bar.querySelector('.selAll').onclick = () => {
      const tiles = [...gal.querySelectorAll('.ptile')];
      const all = tiles.every((t) => picked.has(t.dataset.photo));
      tiles.forEach((t) => { t.classList.toggle('picked', !all); if (all) picked.delete(t.dataset.photo); else picked.add(t.dataset.photo); });
      refreshBar();
    };
    gal.addEventListener('click', (e) => { // while selecting, a click on a tile ticks it instead of opening it
      if (!selecting) return;
      const tile = e.target.closest('.ptile');
      if (!tile) return;
      e.preventDefault(); e.stopPropagation();
      const k = tile.dataset.photo;
      if (picked.has(k)) { picked.delete(k); tile.classList.remove('picked'); } else { picked.add(k); tile.classList.add('picked'); }
      refreshBar();
    }, true);
    bar.querySelector('.selMove').onclick = () => moveManyModal(layout, picked, commit, o);

    // captions: click one to edit, Enter or click away to save (Esc cancels)
    const capClick = (e) => {
      const cap = e.target.closest('[data-cap]');
      if (!cap || cap.querySelector('textarea')) return;
      const photo = photoOf.get(cap.dataset.cap);
      // a writing box that grows with the caption (Enter saves, Shift+Enter is a new line, Esc cancels)
      const inp = document.createElement('textarea');
      inp.className = 'cap-edit'; inp.dataset.roomy = '1'; inp.rows = 2;
      inp.value = photo.caption || ''; inp.maxLength = 500; inp.placeholder = 'Add a caption';
      const fit = () => { inp.style.height = 'auto'; inp.style.height = (inp.scrollHeight + 2) + 'px'; };
      cap.textContent = ''; cap.classList.add('editing'); cap.appendChild(inp); fit(); inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
      inp.addEventListener('input', fit);
      let done = false;
      const finish = async (save) => {
        if (done) return; done = true;
        const text = inp.value.trim();
        if (save && text !== (photo.caption || '')) {
          try { await api(`${o.captionBase}/${photo.id}`, { json: { caption: text }, method: 'PUT' }); photo.caption = text; }
          catch (err) { toast(err.message); }
        }
        cap.classList.remove('editing');
        cap.innerHTML = photo.caption ? esc(photo.caption) : '<span class="ph">Add a caption</span>';
        fitCaps();
      };
      inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') finish(false); });
      inp.addEventListener('blur', () => finish(true));
    };
    all('.pgrid').forEach((g) => g.addEventListener('click', capClick));

    // ---- rearranging: drag to reorder, drag a corner to resize, scissors to crop ----
    const itemMap = () => new Map(layout.sections.flatMap((sec) => sec.items).map((i) => [i.photoId || i.textId, i]));
    let saveTimer;
    const saveLayout = (soon) => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        try { owner.layout = await api(o.layoutUrl, { json: { sections: layout.sections }, method: 'PUT' }); }
        catch (err) { toast(err.message); }
      }, soon ? 350 : 0);
    };
    const syncFromDom = () => {
      const m = itemMap();
      layout.sections.forEach((sec) => {
        const g = root.querySelector(`.pgrid[data-section="${sec.id}"]`);
        sec.items = [...g.querySelectorAll('.ptile')].map((t) => m.get(t.dataset.photo));
      });
    };
    if (window.Sortable) {
      all('.pgrid').forEach((g) => sortables.push(new Sortable(g, {
        group: 'photos-' + owner.id, animation: 150, draggable: '.ptile', filter: '.rz, .rz-edge, .tcrop, .trot, .tmove, .tedit, .tdel, .cap', preventOnFilter: false,
        delay: 250, delayOnTouchOnly: true, touchStartThreshold: 8, ghostClass: 'drag-ghost', // on a phone: press and hold, then drag
        onEnd: () => { syncFromDom(); fitCaps(); saveLayout(false); all('.pgrid').forEach((g) => g.classList.toggle('empty', !g.querySelector('.ptile'))); },
      })));
    }
    all('.rz, .rz-edge').forEach((rz) => rz.addEventListener('pointerdown', (e) => {
      const mode = rz.classList.contains('rz-r') ? 'width' : rz.classList.contains('rz-b') ? 'height' : 'both'; // which way this handle stretches
      e.preventDefault(); e.stopPropagation();
      const tile = rz.closest('.ptile'), grid = tile.parentElement, it = itemMap().get(tile.dataset.photo);
      const cs = getComputedStyle(grid);
      const gap = parseFloat(cs.columnGap) || 14, cols = cs.gridTemplateColumns.split(' ').length;
      const colW = (grid.clientWidth - gap * (cols - 1)) / cols, rowH = parseFloat(cs.gridAutoRows) || colW * 0.8;
      const start = { x: e.clientX, y: e.clientY, w: it.w, h: it.h };
      try { rz.setPointerCapture(e.pointerId); } catch { /* fine without capture */ }
      tile.classList.add('resizing');
      const move = (ev) => {
        const nw = mode === 'height' ? start.w : Math.min(Math.min(3, cols), Math.max(1, start.w + Math.round((ev.clientX - start.x) / (colW + gap))));
        const nh = mode === 'width' ? start.h : Math.min(3, Math.max(1, start.h + Math.round((ev.clientY - start.y) / (rowH + gap))));
        if (nw !== it.w || nh !== it.h) { tile.classList.remove(`w${it.w}`, `h${it.h}`); it.w = nw; it.h = nh; tile.classList.add(`w${nw}`, `h${nh}`); }
      };
      const up = () => {
        rz.removeEventListener('pointermove', move); rz.removeEventListener('pointerup', up); rz.removeEventListener('pointercancel', up);
        tile.classList.remove('resizing');
        if (it.w !== start.w || it.h !== start.h) { paintTile(tile, it); fitCaps(); saveLayout(true); }
      };
      rz.addEventListener('pointermove', move); rz.addEventListener('pointerup', up); rz.addEventListener('pointercancel', up);
    }));
    all('.trot').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      const key = b.closest('.ptile').dataset.photo, photo = photoOf.get(key), next = ((photo.rotate || 0) + 90) % 360;
      try {
        await api(`${o.captionBase}/${photo.id}`, { json: { rotate: next }, method: 'PUT' });
        photo.rotate = next;
        turnTile(key);
      } catch (err) { toast(err.message); }
    });
    // a quarter turn also turns the tile on its side: a tall photo becomes a wide one (and the crop starts centered again)
    function turnTile(key) {
      const it = itemMap().get(key), tile = root.querySelector(`.ptile[data-photo="${key}"]`);
      if (!it) return false;
      [it.w, it.h] = [it.h, it.w];
      it.crop = null; it.zoom = 1;
      if (tile) {
        tile.className = tile.className.replace(/\bw\d\b/, 'w' + it.w).replace(/\bh\d\b/, 'h' + it.h);
        paintTile(tile, it);
      }
      fitCaps();
      saveLayout(false);
      return true;
    }
    rotateHooks.push((p) => photoOf.has(p.id) && turnTile(p.id));
    all('.tcrop').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const tile = b.closest('.ptile');
      const it = itemMap().get(tile.dataset.photo);
      tileCropModal(photoOf.get(tile.dataset.photo), it, tile.querySelector('.tpic'), () => { paintTile(tile, it); saveLayout(false); });
    });

    // ---- sections: add, rename, reorder, remove; move photos between them ----
    const commit = async () => { // save the new structure, then redraw the page
      try {
        owner.layout = await api(o.layoutUrl, { json: { sections: layout.sections }, method: 'PUT' });
        await refresh(); route();
      } catch (err) { toast(err.message); }
    };
    const newSection = (vals) => ({ id: crypto.randomUUID(), title: vals.title, text: vals.text, level: vals.level, textOnly: !!vals.textOnly, items: [] });
    all('.psec-tools [data-sec]').forEach((b) => b.onclick = () => {
      const si = Number(Array.prototype.indexOf.call(all('.psec'), b.closest('.psec'))), act = b.dataset.sec, secs = layout.sections;
      if (act === 'toplace') return placePickModal(o.places, secs[si], (toId) => o.moveSection(secs.filter((_, k) => k !== si), secs[si], toId).catch((err) => toast(err.message)));
      if (act === 'textbox') return textBoxModal(null, (text) => { secs[si].items.push({ textId: crypto.randomUUID(), text, w: 2, h: 1 }); commit(); });
      if (act === 'edit') return sectionModal(secs[si], (v) => { secs[si].title = v.title; secs[si].text = v.text; secs[si].level = v.level; commit(); });
      if (act === 'add') return addChooser((kind) => sectionModal(null, (v) => { secs.splice(si + 1, 0, newSection(v)); commit(); }, kind));
      if (act === 'up' || act === 'down') { const j = si + (act === 'up' ? -1 : 1); [secs[si], secs[j]] = [secs[j], secs[si]]; return commit(); }
      if (act === 'del') {
        const n = secs[si].items.length;
        const near = (from, step) => { for (let k = from; k >= 0 && k < secs.length; k += step) if (!secs[k].textOnly) return secs[k]; return null; };
        const neighbour = near(si - 1, -1) || near(si + 1, 1);
        if (n && !neighbour) return toast('Add another photo section first, so these photos have somewhere to go.');
        if (n && !confirm(`Remove this section? Its ${n} photo${n > 1 ? 's' : ''} will move to ${neighbour.title ? '“' + neighbour.title + '”' : 'the section next to it'} (they are not deleted).`)) return;
        if (n) { if (secs.indexOf(neighbour) > si) neighbour.items.unshift(...secs[si].items); else neighbour.items.push(...secs[si].items); }
        secs.splice(si, 1);
        commit();
      }
    });
    const up = root.querySelector('.addPhotos');
    if (up) up.onclick = o.addPhotos;
    const add = root.querySelector('.addSection');
    if (add) add.onclick = () => addChooser((kind) => sectionModal(null, (v) => { layout.sections.push(newSection(v)); commit(); }, kind));
    all('.tedit').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const it = itemMap().get(b.closest('.ptile').dataset.photo);
      textBoxModal(it, (text) => { it.text = text; commit(); });
    });
    all('.tdel').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const key = b.closest('.ptile').dataset.photo;
      if (!confirm('Delete this text box?')) return;
      layout.sections.forEach((sec) => { sec.items = sec.items.filter((i) => (i.photoId || i.textId) !== key); });
      commit();
    });
    all('.tmove').forEach((b) => b.onclick = (e) => { e.stopPropagation(); moveModal(layout, b.closest('.ptile').dataset.photo, commit, o); });
  }
  return { html, mount };
}

// What the move dialogs need on a trip page: the other places AND extra sections (Food...) of the trip, and a way to send a move.
function tripMoveOpts(trip, fromId) {
  const withPart = (o, name) => { const pt = (trip.parts || []).find((x) => x.id === o.partId); return pt ? `${pt.title} · ${name}` : name; };
  const holders = [...sortedPlaces(trip).map((p) => ({ id: p.id, name: withPart(p, p.name), obj: p })), ...(trip.extras || []).map((x) => ({ id: x.id, name: withPart(x, x.title), obj: x }))].filter((h) => h.id !== fromId);
  const send = async (fromSections, sections, toId, items) => {
    const target = holders.find((h) => h.id === toId);
    const toSections = normalizedLayout(target.obj, trip.photos.filter((p) => p.placeId === toId || p.extraId === toId)).sections;
    let moved;
    if (sections) { toSections.push(...sections); moved = sections.flatMap((s) => s.items); }
    else { // single or ticked photos: they join the end of the last photo section there
      let host = [...toSections].reverse().find((s) => !s.textOnly);
      if (!host) { host = { id: crypto.randomUUID(), title: '', text: '', level: 1, textOnly: false, items: [] }; toSections.push(host); }
      host.items.push(...items); moved = items;
    }
    await api(`/api/trips/${trip.id}/move-section`, { method: 'PUT', json: { fromPlace: fromId, toPlace: toId, photoIds: moved.filter((i) => i.photoId).map((i) => i.photoId), fromSections, toSections } });
    await refresh(); route(); toast(`Moved to ${target.name}`);
  };
  return {
    places: holders.map((h) => ({ id: h.id, name: h.name })),
    moveSection: (fromSections, section, toId) => send(fromSections, [section], toId),
    moveItems: (fromSections, items, toId) => send(fromSections, null, toId, items),
  };
}

// ---------- place page: notes about the place at the top, then an even grid of photos with captions ----------
function renderPlace(tripId, placeId) {
  const trip = state.trips.find((t) => t.id === tripId);
  const everyPlace = trip ? sortedPlaces(trip) : [];
  const mine = everyPlace.find((p) => p.id === placeId);
  const places = mine ? everyPlace.filter((p) => (p.partId || null) === (mine.partId || null)) : []; // next/previous stay inside its part
  const idx = places.findIndex((p) => p.id === placeId);
  if (idx < 0) { $('#app').innerHTML = '<div class="wrap"><div class="empty">Place not found. <a href="#/travels">Back to all trips</a></div></div>'; return; }
  const place = places[idx], prev = places[idx - 1], next = places[idx + 1];
  const photos = trip.photos.filter((p) => p.placeId === place.id);
  const ad = state.admin;
  const part = (trip.parts || []).find((x) => x.id === place.partId);
  const backHref = part ? `#/trip/${trip.id}/part/${part.id}` : `#/trip/${trip.id}`, backName = part ? part.title : trip.title;
  const link = (p) => `#/trip/${trip.id}/place/${p.id}`;
  const when = !place.date ? ''
    : place.endDate && place.endDate !== place.date ? fmtRange(place.date, place.endDate)
    : fmtDate(place.date, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  const gal = makeGallery({
    owner: place, photos, layoutUrl: `/api/trips/${trip.id}/places/${place.id}/layout`, captionBase: `/api/trips/${trip.id}/photos`,
    openPhoto: (list, i) => lightbox(list, i, trip),
    ...tripMoveOpts(trip, place.id),
  });
  const notesHtml = () => (place.notes
    ? `<div class="place-notes">${rich(place.notes)}</div>${ad ? '<button id="editNotes" class="small">✎ Edit notes</button>' : ''}`
    : (ad ? '<button id="editNotes" class="primary small">+ Write about this place</button>' : ''));

  $('#app').innerHTML = `
    <div class="wrap">
      <a class="back" href="${backHref}">← ${esc(backName)}</a>
      <div class="meta" style="margin-top:14px">Stop ${idx + 1} of ${places.length}${when ? ' · ' + esc(when) : ''}</div>
      <h1 class="place-title">${esc(place.name)}</h1>
      ${ad ? `<div class="toolbar"><button id="pPhotos" class="primary">+ Add photos</button><button id="pCover">Cover photo</button><button id="pEdit">Edit place</button><button id="pDel" class="danger">Delete place</button></div>` : ''}
      <div id="notesBox" class="notes-box">${notesHtml()}</div>
      ${ad && !photos.length ? '<div class="empty">No photos yet — click “+ Add photos”.</div>' : ''}${gal.html}
      <div class="pager">
        ${prev ? `<a href="${link(prev)}">← ${esc(prev.name)}</a>` : '<span></span>'}
        ${next ? `<a href="${link(next)}">${esc(next.name)} →</a>` : '<span></span>'}
      </div>
    </div>`;

  if (map) { map.remove(); map = null; } // no map on this page; drop the one from the previous page
  gal.mount($('#app'));
  if (!ad) return;

  // notes: edit in place
  const box = $('#notesBox');
  box.addEventListener('click', (e) => {
    if (!e.target.closest('#editNotes')) return;
    box.innerHTML = `<textarea id="notesText" placeholder="What did you do here? Tips, favourites, places to eat…">${esc(place.notes)}</textarea>
      <div class="toolbar"><button id="notesSave" class="primary small">Save</button><button id="notesCancel" class="small">Cancel</button></div>`;
    const ta = $('#notesText'); attachFmt(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    $('#notesCancel').onclick = () => { box.innerHTML = notesHtml(); };
    $('#notesSave').onclick = async () => {
      try {
        await api(`/api/trips/${trip.id}/places/${place.id}/notes`, { json: { notes: ta.value }, method: 'PUT' });
        await refresh(); route(); toast('Notes saved');
      } catch (err) { toast(err.message); }
    };
  });

  $('#pPhotos').onclick = () => pickPhotos(trip, place.id);
  $('#pCover').onclick = () => coverModal(trip, place);
  $('#pEdit').onclick = () => placeModal(trip, place);
  $('#pDel').onclick = async () => {
    if (!confirm(`Delete “${place.name}”? Its photos will be removed from the page too.`)) return;
    try { await api(`/api/trips/${trip.id}/places/${place.id}`, { method: 'DELETE' }); await refresh(); location.hash = backHref; } catch (err) { toast(err.message); }
  };
}


// ---------- login ----------
function loginModal() {
  const auth = state.auth || {};
  const m = modal(`<h2>Admin login</h2>
    ${auth.access ? '<p><a class="btn primary" href="/admin">Sign in with an emailed code</a></p>' : ''}
    ${auth.password ? `<form>
      <label>${auth.access ? 'Or use the password' : 'Password'}<input type="password" name="password" required></label>
      <p class="hint">Only needed by you, to add and edit trips. Visitors can browse without logging in.</p>
      <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary">Log in</button></div></form>` : ''}
    ${!auth.access && !auth.password ? '<p class="hint">Editing isn’t turned on for this site yet. See SETUP.md.</p><div class="btns"><button type="button" data-close>Close</button></div>' : ''}`);
  if (!auth.password) return;
  m.el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/login', { json: { password: new FormData(e.target).get('password') } });
      m.close(); await refresh(); route(); toast('You’re logged in — you can now edit.');
    } catch (err) { $('.error', m.el).textContent = err.message; }
  };
}
$('#loginBtn').onclick = async () => {
  if (state.admin) { await api('/api/logout', { method: 'POST' }); await refresh(); route(); } else loginModal();
};

// ---------- router ----------
// The page people see before they enter the site password.
function renderLock() {
  $('#app').innerHTML = `<div class="wrap lockwrap"><div class="lockcard">
    <h1>${esc((state.site && state.site.title) || 'Private site')}</h1>
    <p>This site is private. Enter the password to continue.</p>
    <form id="lockForm"><input type="password" name="password" placeholder="Password" autocomplete="current-password" required autofocus>
      <button class="primary">Enter</button><div class="error"></div></form></div></div>`;
  $('#lockForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#lockForm button'); btn.disabled = true;
    try {
      await api('/api/unlock', { json: { password: new FormData(e.target).get('password') } });
      await refresh(); route();
    } catch (err) { $('#lockForm .error').textContent = err.message; btn.disabled = false; $('#lockForm input').select(); }
  };
}

function route() {
  rotateHooks.length = 0;
  if (state.locked) return renderLock();
  const h = location.hash.slice(1) || '/';
  const pm = h.match(/^\/trip\/([^/]+)\/place\/([^/]+)$/);
  const m = h.match(/^\/trip\/([^/]+)$/);
  const ptm = h.match(/^\/trip\/([^/]+)\/part\/([^/]+)$/);
  const am = h.match(/^\/a\/([^/?]+)(?:\?.*)?$/);
  const em = h.match(/^\/e\/([^/]+)$/);
  if (pm) renderPlace(pm[1], pm[2]);
  else if (ptm) renderPart(ptm[1], ptm[2]);
  else if (m) renderTrip(m[1]);
  else if (h === '/travels') renderHome();
  else if (am) renderArea(am[1]);
  else if (em) renderEntry(em[1]);
  else renderLanding();
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

// ---------- roomy writing boxes ----------
// Every writing box grows to fit its text as you type (no little scrolling window), and has a ⤢ button that
// opens it in a big, nearly full-screen editor. Done puts the text back (as if typed), Cancel leaves it alone.
(function roomyTextareas() {
  const grow = (ta) => {
    if (!ta.offsetParent) return; // hidden: sized when it shows
    const min = parseFloat(getComputedStyle(ta).minHeight) || 0;
    ta.style.height = 'auto';
    ta.style.height = Math.max(min, ta.scrollHeight + 2) + 'px';
  };
  const openBig = (ta) => {
    const label = ta.closest('label');
    const title = (label && label.firstChild && label.firstChild.textContent.trim()) || 'Notes';
    const m = modal(`<h2>${esc(title)}</h2><textarea id="bigText" class="big-text" placeholder="${esc(ta.placeholder || '')}"></textarea>
      <div class="btns"><button type="button" data-close>Cancel</button><button type="button" class="primary" id="bigDone">Done</button></div>`);
    m.el.classList.add('modal-big');
    const big = m.el.querySelector('#bigText');
    big.value = ta.value; big.focus(); big.setSelectionRange(big.value.length, big.value.length);
    m.el.querySelector('#bigDone').onclick = () => {
      if (big.value !== ta.value) { ta.value = big.value; ta.dispatchEvent(new Event('input', { bubbles: true })); }
      m.close(); grow(ta); ta.focus();
    };
  };
  const enhance = (ta) => {
    if (ta.dataset.roomy || ta.id === 'bigText') return;
    ta.dataset.roomy = '1';
    const wrap = document.createElement('div');
    wrap.className = 'roomy';
    ta.parentNode.insertBefore(wrap, ta); wrap.appendChild(ta);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'roomy-pop'; b.title = 'Open in a big editor'; b.setAttribute('aria-label', 'Open in a big editor'); b.textContent = '⤢';
    b.onclick = (e) => { e.preventDefault(); openBig(ta); };
    wrap.appendChild(b);
    requestAnimationFrame(() => grow(ta)); setTimeout(() => grow(ta), 300);
  };
  document.addEventListener('input', (e) => { if (e.target.tagName === 'TEXTAREA') grow(e.target); });
  document.addEventListener('focusin', (e) => { if (e.target.tagName === 'TEXTAREA') grow(e.target); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => document.querySelectorAll('textarea[data-roomy]').forEach(grow));
  window.addEventListener('resize', () => document.querySelectorAll('textarea[data-roomy]').forEach(grow));
  new MutationObserver(() => document.querySelectorAll('textarea:not([data-roomy])').forEach(enhance))
    .observe(document.body, { childList: true, subtree: true });
})();


// ---------- one-time import from the old thebrodies.com ----------
async function importOldModal() {
  let info;
  try { info = await api('/api/import-old'); } catch (err) { return toast(err.message, 6000); }
  const m = modal(`<h2>Import from the old site</h2>
    <p class="meta">Trips already brought over are ticked off; importing again replaces them. The old site isn’t changed.</p>
    <div class="imp-list">${info.trips.map((t) => `<label class="imp-row"><input type="checkbox" value="${esc(t.slug)}" ${t.done ? '' : 'checked'}> ${esc(t.name)} ${t.done ? '<span class="meta">(already here)</span>' : ''}</label>`).join('')}</div>
    <label class="imp-row"><input type="checkbox" id="impCocktails" checked> Cocktails (${info.cocktails})</label>
    <pre class="imp-log" id="impLog" hidden></pre>
    <div class="btns"><button type="button" data-close>Close</button><button type="button" id="impPins" title="Find map pins for places that came across without one">Fix missing map pins</button><button type="button" id="impReview" title="List every place with the country its pin is in, odd ones first">Review map pins</button><button type="button" class="primary" id="impGo">Import</button></div>`);
  const log = m.el.querySelector('#impLog');
  const say = (line) => { log.hidden = false; log.textContent += line + '\n'; log.scrollTop = log.scrollHeight; };
  m.el.querySelector('#impReview').onclick = () => { m.close(); reviewPins(); };
  m.el.querySelector('#impPins').onclick = async (e) => {
    e.target.disabled = true;
    let list = [];
    try { list = await api('/api/import-old/pinless'); } catch (err) { return say('✗ ' + err.message); }
    if (!list.length) say('Every place already has a map pin.');
    for (const t of list) {
      say(`… ${t.title} (${t.missing} without a pin)`);
      try {
        const r = await api(`/api/import-old/fix-pins?id=${encodeURIComponent(t.id)}`, { method: 'POST', json: {} });
        r.fixed.forEach((n) => say('   ✓ found ' + n));
        r.guessed.forEach((n) => say('   ~ placed next to the trip’s other stops: ' + n));
        r.still.forEach((n) => say('   ✗ still no pin: ' + n + ' (set it in Edit place)'));
      } catch (err) { say(`✗ ${t.title}: ${err.message}`); }
    }
    say('Done.');
    await refresh(); route();
  };
  m.el.querySelector('#impGo').onclick = async (e) => {
    e.target.disabled = true;
    const picked = [...m.el.querySelectorAll('.imp-list input:checked')].map((i) => i.value);
    for (const slug of picked) {
      const t = info.trips.find((x) => x.slug === slug);
      say(`… ${t.name}`);
      try {
        const r = await api(`/api/import-old/trip?slug=${encodeURIComponent(slug)}${t.done ? '&force=1' : ''}`, { method: 'POST', json: {} });
        say(`✓ ${r.title}: ${r.places} places, ${r.photos} photos`);
        (r.notes || []).forEach((n) => say('   ' + n));
      } catch (err) { say(`✗ ${t.name}: ${err.message}`); }
    }
    if (m.el.querySelector('#impCocktails').checked) {
      try { const r = await api('/api/import-old/cocktails', { method: 'POST', json: {} }); say(`✓ Cocktails: ${r.added} added`); }
      catch (err) { say(`✗ Cocktails: ${err.message}`); }
    }
    say('Done.');
    await refresh(); route();
  };
}


// ---------- review map pins: every place with where its pin is, the odd ones first ----------
// A pin is "odd" when it is far (over ~900 km) from the middle of the trip's other pins, or in a country none of
// the trip's other places are in. Click a place to fix it in "Edit place" (search, or click the map).
function reviewPins() {
  const km = (a, b) => { const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r; return Math.sqrt(x * x + y * y) * 6371; };
  const median = (v) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const rows = [];
  for (const t of sortedTrips()) {
    const pinned = t.places.filter((p) => p.lat || p.lng);
    for (const p of t.places) {
      const others = pinned.filter((o) => o !== p);
      let why = '';
      if (!p.lat && !p.lng) why = 'no pin';
      else if (others.length) {
        const mid = { lat: median(others.map((o) => o.lat)), lng: median(others.map((o) => o.lng)) };
        const d = km(p, mid);
        if (d > 900) why = `${Math.round(d).toLocaleString()} km from the trip’s other stops`;
        else if (p.country && !others.some((o) => o.country === p.country)) why = 'only stop in ' + p.country;
      }
      rows.push({ t, p, why });
    }
  }
  rows.sort((a, b) => (b.why ? 1 : 0) - (a.why ? 1 : 0));
  const odd = rows.filter((r) => r.why).length;
  const m = modal(`<h2>Review map pins</h2>
    <p class="meta">${odd ? `${odd} look odd and are listed first.` : 'Nothing looks odd.'} Click a place to fix its pin: search for it, or click the map.</p>
    <div class="imp-list pin-list">${rows.map((r, i) => `<button type="button" class="pin-row${r.why ? ' odd' : ''}" data-i="${i}">
      <span><b>${esc(r.p.name)}</b> <span class="meta">· ${esc(r.t.title)}</span></span>
      <span class="meta">${esc(r.p.country || '—')}${r.why ? ` · <span class="pin-why">${esc(r.why)}</span>` : ''}</span></button>`).join('')}</div>
    <div class="btns"><button type="button" id="pinCopy" title="Copy every place as a list you can edit (or send to Claude)">Copy list</button><button type="button" id="pinPaste">Set pins from a list</button><button type="button" id="pinRebuild" title="Redraw the big Our Travels map from every trip's stops">Rebuild the big map</button><button type="button" data-close>Close</button></div>`);
  m.el.querySelector('#pinCopy').onclick = async () => {
    const text = rows.map((r) => `${r.t.title} › ${r.p.name} = ${r.p.country || '?'}${r.why ? '   (odd: ' + r.why + ')' : ''}   [${r.t.id}/${r.p.id}]`).join('\n');
    try { await navigator.clipboard.writeText(text); toast('List copied — paste it into a message or a document'); }
    catch { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast('List copied'); }
  };
  m.el.querySelector('#pinPaste').onclick = () => { m.close(); setPinsModal(); };
  m.el.querySelector('#pinRebuild').onclick = async () => { m.close(); const ids = (await api('/api/import-old/trip-ids')).map((x) => x.id); rebuildDestsModal(ids); };
  m.el.querySelectorAll('.pin-row').forEach((b) => b.onclick = () => {
    const { t, p } = rows[Number(b.dataset.i)];
    m.close();
    location.hash = `#/trip/${t.id}/place/${p.id}`;
    setTimeout(() => placeModal(state.trips.find((x) => x.id === t.id), state.trips.find((x) => x.id === t.id).places.find((x) => x.id === p.id)), 400);
  });
}


// Paste lines like  "Spain & Portugal › Cordoba = Córdoba, Spain   [tripId/placeId]"  and each pin moves to that search.
function setPinsModal() {
  const m = modal(`<h2>Set pins from a list</h2>
    <p class="meta">One place per line, as copied from “Review map pins”, with the right place after the “=”, e.g. <i>Córdoba, Spain</i>. Lines without the [code] at the end are skipped.</p>
    <textarea id="pinText" style="min-height:240px" placeholder="Spain & Portugal › Cordoba = Córdoba, Spain   [old-…/…]"></textarea>
    <pre class="imp-log" id="pinLog" hidden></pre>
    <div class="btns"><button type="button" data-close>Close</button><button type="button" class="primary" id="pinGo">Set pins</button></div>`);
  const log = m.el.querySelector('#pinLog');
  const say = (line) => { log.hidden = false; log.textContent += line + '\n'; log.scrollTop = log.scrollHeight; };
  m.el.querySelector('#pinGo').onclick = async (e) => {
    const items = [];
    for (const line of m.el.querySelector('#pinText').value.split('\n')) {
      const ids = /\[([^\/\]\s]+)\/([^\]\s]+)\]\s*$/.exec(line);
      const eq = line.indexOf('=');
      if (!ids || eq < 0) continue;
      const q = line.slice(eq + 1, ids.index).replace(/\(odd:[^)]*\)/, '').trim();
      if (q && q !== '?') items.push({ tripId: ids[1], placeId: ids[2], q });
    }
    if (!items.length) return say('No lines with a [code] at the end were found.');
    e.target.disabled = true;
    for (let i = 0; i < items.length; i += 20) { // a few at a time (each search takes about a second)
      try {
        const r = await api('/api/import-old/set-pins', { method: 'POST', json: { items: items.slice(i, i + 20) } });
        r.results.forEach((x) => say(x.ok ? `✓ ${x.name} → ${x.where}` : `✗ ${x.name || ''} “${x.q}”: ${x.why}`));
      } catch (err) { say('✗ ' + err.message); }
    }
    say('Updating the big map for these trips…');
    await rebuildDests([...new Set(items.map((x) => x.tripId))], say);
    say('Done.'); e.target.disabled = false;
    await refresh(); route();
  };
}

// Redraw "where it went" (the big Our Travels map) from each trip's stops. About a second per stop.
async function rebuildDests(ids, say) {
  for (const id of ids) {
    try {
      const r = await api(`/api/import-old/rebuild-dests?id=${encodeURIComponent(id)}`, { method: 'POST', json: {} });
      say(`✓ ${r.title}: ${(r.destinations || []).map((d) => d.city || d.state || d.country).join(', ') || '—'}`);
    } catch (err) { say('✗ ' + err.message); }
  }
}
function rebuildDestsModal(ids) {
  const m = modal(`<h2>Rebuild the big map</h2><p class="meta">Each trip’s stops are looked up (about a second each), so this takes a few minutes. Keep this open.</p>
    <pre class="imp-log" id="rbLog"></pre><div class="btns"><button type="button" data-close>Close</button></div>`);
  const log = m.el.querySelector('#rbLog');
  const say = (line) => { log.textContent += line + '\n'; log.scrollTop = log.scrollHeight; };
  (async () => { await rebuildDests(ids, say); say('Done.'); await refresh(); route(); })();
}
