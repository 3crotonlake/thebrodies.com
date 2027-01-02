// A "pages" section is named by year (one page per year) only when its pages are called "Year";
// otherwise (Books, Cocktails, …) each page has its own title and the pages stay in the order they were added.
const yearPages = (area) => area.type === 'pages' && /^year$/i.test(area.itemLabel || '');
// The sections of the site besides Our Travels: the front page with a card for each section, a section's page
// (a card for each year, or one long page of projects), and the page of one entry. Loaded after app.js and shares its helpers.

const dropMap = () => { if (map) { map.remove(); map = null; } }; // pages without a map drop the one from the previous page
const areaList = () => (state.site && state.site.areas) || [];
const areaHref = (a) => (a.type === 'travel' ? '#/travels' : `#/a/${a.id}`);
const entryCover = (e) => e.photos.find((p) => p.id === e.coverPhotoId) || e.photos[0];
const countText = (n, label) => `${n} ${String(label || 'Entry').toLowerCase()}${n === 1 ? '' : 's'}`;
// a card-style section lists its newest year first; a long page keeps the order you gave it
function sortedEntries(area) {
  const list = (state.entries || []).filter((e) => e.area === area.id);
  return yearPages(area) ? list.sort((a, b) => (b.year || 0) - (a.year || 0)) : list;
}
const notFoundPage = (what) => { dropMap(); $('#app').innerHTML = `<div class="wrap"><div class="empty">${what} not found. <a href="#/">Back to the home page</a></div></div>`; };

function renderNav() {
  const el = $('#navLinks');
  if (el) el.innerHTML = state.locked ? '' : areaList().map((a) => `<a href="${areaHref(a)}">${esc(a.title)}</a>`).join('');
}

// ---------- the front page ----------
// the picture on a section's card: the one chosen with ✎ (a photo already on the site, or a new upload), else the newest cover
const areaPool = (a) => (a.type === 'travel' ? state.trips.flatMap((t) => t.photos) : (state.entries || []).filter((e) => e.area === a.id).flatMap((e) => e.photos));
const ownAreaCover = (a) => {
  const c = a.cover;
  if (!c) return null;
  if (c.photoId) return [...state.trips, ...(state.entries || [])].flatMap((x) => x.photos).find((p) => p.id === c.photoId) || null; // gone with its photo: back to automatic
  return c.publicId ? { id: 'asset-' + c.publicId, publicId: c.publicId, width: c.width, height: c.height, video: c.video, asset: true } : null;
};
function areaCard(a) {
  const own = ownAreaCover(a);
  if (a.type === 'travel') {
    const t = sortedTrips().find((x) => coverOf(x));
    return { photo: own || (t && coverOf(t)), crop: own ? a.cover.crop : t && t.cropTile, n: countText(state.trips.length, 'trip'), own };
  }
  if (a.type === 'watchlist') {
    const w = state.watch;
    return { photo: own, crop: own ? a.cover.crop : null, n: w ? countText(w.items.length, 'title') : '', own, posters: !own && w ? w.items.filter((i) => i.poster).slice(0, 4).map((i) => i.poster) : [] };
  }
  const list = sortedEntries(a), e = list.find((x) => entryCover(x));
  const n = a.type === 'gallery' ? countText(list.reduce((s, x) => s + x.photos.length, 0), 'photo') : countText(list.length, a.itemLabel);
  return { photo: own || (e && entryCover(e)), crop: own ? a.cover.crop : e && e.cropTile, n, own };
}

function areaCoverModal(a) {
  const { photo, crop, own } = areaCard(a);
  coverPicker({
    title: `Picture for “${esc(a.title)}”`,
    hint: 'This photo shows on this section’s card on the front page.',
    aspect: '4 / 3',
    pool: areaPool(a),
    poolHint: ' to this section',
    current: photo || null,
    crop: own ? crop : null,
    upload: async (file) => { const r = await uploadAsset(file, null); return { id: 'asset-' + r.publicId, asset: true, ...r }; },
    onSave: (p, c) => api(`/api/areas/${a.id}/cover`, { method: 'PUT', json: p.asset ? { publicId: p.publicId, width: p.width, height: p.height, video: !!p.video, crop: c } : { photoId: p.id, crop: c } }),
    onAuto: a.cover ? () => api(`/api/areas/${a.id}/cover`, { method: 'PUT', json: { clear: true } }) : null,
  });
}

function renderLanding() {
  dropMap();
  const ad = state.admin;
  const cards = areaList().map((a) => {
    const { photo, crop, n, posters } = areaCard(a);
    return `<div class="acardwrap"><a class="acard" href="${areaHref(a)}">
      ${posters && posters.length ? `<div class="acard-img poster-strip">${posters.map((u) => `<img src="${esc(u)}" alt="" loading="lazy">`).join('')}</div>`
        : `<div class="acard-img zcov" style="${photo ? zcov(photo, crop) : ''}"></div>`}
      <div class="acard-t">${esc(a.title)}</div><div class="acard-n">${esc(n)}</div></a>
      ${ad ? `<button type="button" class="tile-edit acov" data-area="${a.id}" title="Change this card’s photo" aria-label="Change the photo of ${esc(a.title)}">✎</button>` : ''}</div>`;
  }).join('');
  $('#app').innerHTML = `<div class="wrap">
    <section class="hero"><h1>${esc(state.site.title)}</h1><p>${esc(state.site.tagline)}</p></section>
    <div class="acards">${cards}</div>
    ${ad ? '<div class="toolbar" style="justify-content:center;margin-top:28px"><button id="editSections" class="primary">Edit sections</button><button id="editSite">Edit title &amp; tagline</button></div>' : ''}
  </div>`;
  if (areaList().some((a) => a.type === 'watchlist') && !state.watch) loadWatch().then(() => { if (location.hash === '' || location.hash === '#/') renderLanding(); });
  if (ad) {
    $('#editSections').onclick = areasModal; $('#editSite').onclick = siteModal;
    document.querySelectorAll('.acov').forEach((b) => b.onclick = () => areaCoverModal(areaList().find((x) => x.id === b.dataset.area)));
  }
}

// ---------- add, rename, reorder and remove the sections of the site ----------
function areasModal() {
  const original = areaList();
  const rows = original.map((a) => ({ ...a }));
  const kind = { travel: 'Trips and the map', watchlist: 'Our movies & series watchlist', pages: 'A card for each, with its own page', long: 'One long page', gallery: 'Photos added straight to the page' };
  const m = modal(`<h2>Sections of the site</h2>
    <p class="hint">These are the cards on the front page. Rename them, put them in a new order, or add another.</p>
    <div id="arows"></div>
    <h3 style="margin-top:18px">Add a section</h3>
    <div class="addsec">
      <input id="newName" maxlength="40" placeholder="Name, e.g. Recipes">
      <select id="newType"><option value="pages">A card for each, each with its own page (like a year)</option><option value="long">One long page with everything stacked (like projects)</option><option value="gallery">Just photos, added straight to the page (like photography)</option></select>
      <input id="newLabel" maxlength="30" placeholder="Each one is called… (e.g. Year, Project, Recipe)">
      <button type="button" id="newAdd" class="small primary">+ Add</button>
    </div>
    <div class="error"></div>
    <div class="btns"><button type="button" data-close>Cancel</button><button class="primary" id="areasSave">Save</button></div>`);
  const draw = () => {
    $('#arows', m.el).innerHTML = rows.map((r, i) => `<div class="arow" data-i="${i}">
      <input class="aname" maxlength="40" value="${esc(r.title)}" aria-label="Section name">
      <span class="meta atype">${r.type === 'travel' || r.type === 'watchlist' ? esc(kind[r.type])
        : `<select class="atypesel" aria-label="Style of this section">${['pages', 'long', 'gallery'].map((k) => `<option value="${k}" ${r.type === k ? 'selected' : ''}>${esc(kind[k])}</option>`).join('')}</select>${r.type === 'gallery' ? '' : ` · each one is called <input class="alabel" maxlength="30" value="${esc(r.itemLabel || '')}" aria-label="What each one is called" placeholder="e.g. Year">`}`}</span>
      <button type="button" class="small" data-act="up" ${i === 0 ? 'disabled' : ''} title="Move up">↑</button>
      <button type="button" class="small" data-act="down" ${i === rows.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
      ${r.type === 'travel' ? '<span class="small-spacer"></span>' : '<button type="button" class="small danger" data-act="del" title="Remove this section">✕</button>'}</div>`).join('');
  };
  draw();
  const rowsEl = $('#arows', m.el);
  rowsEl.addEventListener('input', (e) => {
    const r = rows[Number(e.target.closest('.arow').dataset.i)];
    if (e.target.classList.contains('aname')) r.title = e.target.value;
    if (e.target.classList.contains('alabel')) r.itemLabel = e.target.value;
  });
  rowsEl.addEventListener('change', (e) => {
    if (!e.target.classList.contains('atypesel')) return;
    rows[Number(e.target.closest('.arow').dataset.i)].type = e.target.value;
    draw();
  });
  rowsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = Number(b.closest('.arow').dataset.i), act = b.dataset.act;
    if (act === 'up' || act === 'down') { const j = i + (act === 'up' ? -1 : 1); [rows[i], rows[j]] = [rows[j], rows[i]]; }
    if (act === 'del') {
      const mine = (state.entries || []).filter((x) => x.area === rows[i].id && (rows[i].type !== 'gallery' || x.photos.length || x.notes)), n = mine.length;
      if (n) { $('.error', m.el).textContent = `“${rows[i].title}” still has ${countText(n, rows[i].itemLabel)} in it. Delete ${n === 1 ? 'it' : 'them'} first, then remove the section.`; return; }
      if (!confirm(`Are you sure you want to delete “${rows[i].title}”? It will be removed when you save.`)) return;
      $('.error', m.el).textContent = '';
      rows.splice(i, 1);
    }
    draw();
  });
  const typeEl = $('#newType', m.el), labelEl = $('#newLabel', m.el);
  $('#newAdd', m.el).onclick = () => {
    const title = $('#newName', m.el).value.trim();
    if (!title) { $('.error', m.el).textContent = 'Give the new section a name.'; return; }
    $('.error', m.el).textContent = '';
    rows.push({ title, type: typeEl.value, itemLabel: labelEl.value.trim() || (typeEl.value === 'gallery' ? 'Photo' : typeEl.value === 'long' ? 'Entry' : 'Page') });
    $('#newName', m.el).value = ''; labelEl.value = '';
    draw();
  };
  $('#areasSave', m.el).onclick = async () => {
    if (rows.some((r) => !r.title.trim())) { $('.error', m.el).textContent = 'Every section needs a name.'; return; }
    try {
      await api('/api/areas', { method: 'PUT', json: { areas: rows.map((r) => ({ id: r.id, title: r.title.trim(), type: r.type, itemLabel: r.itemLabel })) } });
      m.close(); await refresh(); renderNav(); route(); toast('Sections saved');
    } catch (err) { $('.error', m.el).textContent = err.message; }
  };
}

// ---------- add or edit one entry (a year, a project, ...) ----------
function entryModal(area, entry) {
  const label = area.itemLabel || 'Entry';
  const m = modal(`<h2>${entry ? 'Edit' : 'New'} ${esc(label.toLowerCase())}</h2><form>
    ${yearPages(area)
      ? `<label>Year<input name="year" type="number" min="1900" max="2100" required value="${entry ? esc(entry.year ?? '') : new Date().getFullYear()}"></label>`
      : `<label>Title<input name="title" maxlength="160" required value="${esc(entry ? entry.title : '')}" placeholder="e.g. ${area.type === 'pages' ? esc(label) + ' name' : 'The garden shed'}"></label>`}
    <label>${area.type === 'pages' ? 'A line for the card' : 'Short description'} <span class="hint">(optional)</span><textarea name="summary" maxlength="600" style="min-height:90px">${esc(entry ? entry.summary : '')}</textarea></label>
    <div class="error"></div>
    <div class="btns">${entry ? '<button type="button" id="entryDel" class="danger" style="margin-right:auto">Delete</button>' : ''}<button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`);
  m.el.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    const body = { title: (f.title || '').trim(), summary: (f.summary || '').trim() };
    if (yearPages(area)) { body.year = Number(f.year); body.title = String(body.year); } // a year page is named by its year
    try {
      const saved = entry
        ? await api(`/api/entries/${entry.id}`, { method: 'PUT', json: body })
        : await api('/api/entries', { method: 'POST', json: { ...body, area: area.id } });
      m.close(); await refresh();
      if (!entry && area.type === 'pages') location.hash = `#/e/${saved.id}`; else route();
    } catch (err) { $('.error', m.el).textContent = err.message; }
  };
  const del = $('#entryDel', m.el);
  if (del) del.onclick = () => deleteEntry(entry, m);
}

async function deleteEntry(entry, m) {
  if (!confirm(`Delete “${entry.title}”? Its photos and notes will be removed too.`)) return;
  try {
    const area = areaList().find((a) => a.id === entry.area);
    await api(`/api/entries/${entry.id}`, { method: 'DELETE' });
    if (m) m.close();
    await refresh();
    if (location.hash === `#/e/${entry.id}`) location.hash = area ? areaHref(area) : '#/'; else route();
  } catch (err) { toast(err.message); }
}

// ---------- one entry: summary, notes, and the photo gallery. Used for a page of its own and for each block of a long page ----------
function entryBlock(entry, opts = {}) {
  const ad = state.admin, long = !!opts.long, gallery = !!opts.gallery; // a gallery is just the photos (and notes) of its section
  const gal = makeGallery({
    owner: entry, photos: entry.photos, layoutUrl: `/api/entries/${entry.id}/layout`, captionBase: `/api/entries/${entry.id}/photos`,
    openPhoto: (list, i) => lightbox(list, i, entry),
    addPhotos: () => pickPhotos(entry), // also next to “+ Add section or text” at the bottom of the page
  });
  const notesHtml = () => (entry.notes
    ? `<div class="place-notes">${rich(entry.notes)}</div>${ad ? '<button class="small eNotesEdit">✎ Edit notes</button>' : ''}`
    : (ad ? '<button class="primary small eNotesEdit">+ Write something</button>' : ''));
  const html = `<article class="eblock${long ? ' long' : ''}" data-entry="${entry.id}">
    ${long ? `<h2 class="e-title">${esc(entry.title)}</h2>` : ''}
    ${entry.summary ? `<p class="e-summary">${esc(entry.summary)}</p>` : ''}
    ${ad && gallery ? '<div class="toolbar"><button class="primary eAdd">+ Add photos</button></div>' : ad ? `<div class="toolbar"><button class="primary eAdd">+ Add photos</button>${long ? '' : '<button class="eCover">Cover photo</button>'}<button class="eEdit">Edit</button>${long ? `<button class="eUp" ${opts.first ? 'disabled' : ''} title="Move this up">↑</button><button class="eDown" ${opts.last ? 'disabled' : ''} title="Move this down">↓</button>` : ''}<button class="danger eDel">Delete</button></div>` : ''}
    <div class="notes-box eNotes">${notesHtml()}</div>
    ${ad && !entry.photos.length ? '<div class="empty">No photos yet — click “+ Add photos”.</div>' : ''}${gal.html}
  </article>`;

  function mount(root) {
    gal.mount(root);
    if (!ad) return;
    const area = areaList().find((a) => a.id === entry.area);
    const box = root.querySelector('.eNotes');
    box.addEventListener('click', (e) => {
      if (!e.target.closest('.eNotesEdit')) return;
      box.innerHTML = `<textarea placeholder="Write about it…">${esc(entry.notes)}</textarea>
        <div class="toolbar"><button class="primary small eNotesSave">Save</button><button class="small eNotesCancel">Cancel</button></div>`;
      const ta = box.querySelector('textarea'); attachFmt(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
      box.querySelector('.eNotesCancel').onclick = () => { box.innerHTML = notesHtml(); };
      box.querySelector('.eNotesSave').onclick = async () => {
        try { await api(`/api/entries/${entry.id}/notes`, { method: 'PUT', json: { notes: ta.value } }); await refresh(); route(); toast('Saved'); }
        catch (err) { toast(err.message); }
      };
    });
    root.querySelector('.eAdd').onclick = () => pickPhotos(entry);
    const cover = root.querySelector('.eCover'); if (cover) cover.onclick = () => coverModal(entry);
    if (gallery) return;
    root.querySelector('.eEdit').onclick = () => entryModal(area, entry);
    root.querySelector('.eDel').onclick = () => deleteEntry(entry);
    for (const [cls, dir] of [['.eUp', -1], ['.eDown', 1]]) {
      const b = root.querySelector(cls);
      if (b) b.onclick = () => moveEntry(area, entry, dir);
    }
  }
  return { html, mount };
}

async function moveEntry(area, entry, dir) {
  const ids = sortedEntries(area).map((e) => e.id), i = ids.indexOf(entry.id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  try { await api(`/api/areas/${area.id}/order`, { method: 'PUT', json: { ids } }); await refresh(); route(); }
  catch (err) { toast(err.message); }
}

// ---------- a section's own page ----------
const galleryMaking = new Set(); // photo-gallery sections whose first set of photos is being created
function renderArea(id) {
  const area = areaList().find((a) => a.id === id);
  if (!area || area.type === 'travel') return notFoundPage('Section');
  if (area.type === 'watchlist') return renderWatchlist(area);
  dropMap();
  const ad = state.admin, list = sortedEntries(area), label = area.itemLabel || 'Entry';
  let body, blocks = [];
  if (area.type === 'gallery') {
    if (!list.length && ad && !galleryMaking.has(area.id)) { // the first visit makes the one set of photos behind the page
      galleryMaking.add(area.id);
      api('/api/entries', { method: 'POST', json: { area: area.id, title: area.title } }).then(refresh).then(route).catch((err) => toast(err.message)).finally(() => galleryMaking.delete(area.id));
    }
    blocks = list.slice(0, 1).map((e) => ({ e, b: entryBlock(e, { gallery: true }) }));
    body = blocks.length ? blocks[0].b.html : `<div class="empty">${ad ? 'Getting ready…' : 'Nothing here yet.'}</div>`;
  } else if (!list.length) {
    body = `<div class="empty">Nothing here yet.${ad ? ` Click “+ New ${esc(label.toLowerCase())}” to add the first one.<div style="margin-top:14px">Or just want to add photos straight to this page?<br><button type="button" class="primary small" id="makeGallery" style="margin-top:8px">Make this a photo gallery</button></div>` : ''}</div>`;
  } else if (area.type === 'long') {
    blocks = list.map((e, i) => ({ e, b: entryBlock(e, { long: true, first: i === 0, last: i === list.length - 1 }) }));
    body = blocks.map(({ b }) => b.html).join('');
  } else {
    body = `<div class="ecards${/^book$/i.test(area.itemLabel || '') ? ' ecards-book' : ''}">${list.map((e) => {
      const c = entryCover(e);
      return `<div class="ecardwrap"><a class="ecard" href="#/e/${e.id}">
        <div class="ecard-img zcov" style="${c ? zcov(c, e.cropTile) : ''}"></div>
        <div class="tt">${esc(e.title)}</div>${e.summary ? `<div class="ecard-s">${esc(e.summary)}</div>` : ''}<div class="ts">${countText(e.photos.length, 'photo')}</div></a>
        ${ad ? `<button type="button" class="tile-edit" data-edit="${e.id}" title="Edit" aria-label="Edit ${esc(e.title)}">✎</button>` : ''}</div>`;
    }).join('')}</div>`;
  }
  $('#app').innerHTML = `<div class="wrap">
    <a class="back" href="#/">← Home</a>
    <div class="section-head"><h1 class="area-title">${esc(area.title)}</h1>${ad && area.type !== 'gallery' ? `<button class="primary" id="newEntry">+ New ${esc(label.toLowerCase())}</button>` : ''}</div>
    ${body}</div>`;
  blocks.forEach(({ e, b }) => b.mount($(`.eblock[data-entry="${e.id}"]`)));
  const ne = $('#newEntry'); if (ne) ne.onclick = () => entryModal(area);
  const mg = $('#makeGallery');
  if (mg) mg.onclick = async () => {
    try {
      await api('/api/areas', { method: 'PUT', json: { areas: areaList().map((a) => ({ id: a.id, title: a.title, type: a.id === area.id ? 'gallery' : a.type, itemLabel: a.itemLabel })) } });
      await refresh(); renderNav(); route();
    } catch (err) { toast(err.message); }
  };
  document.querySelectorAll('.ecardwrap .tile-edit').forEach((b) => b.onclick = () => entryModal(area, state.entries.find((x) => x.id === b.dataset.edit)));
}

// ---------- the page of one entry (a year, ...) ----------
function renderEntry(id) {
  const entry = (state.entries || []).find((e) => e.id === id);
  const area = entry && areaList().find((a) => a.id === entry.area);
  if (!entry || !area) return notFoundPage('Page');
  if (area.type === 'long' || area.type === 'gallery') { location.hash = areaHref(area); return; }
  dropMap();
  const blk = entryBlock(entry);
  const book = /^book$/i.test(area.itemLabel || '');
  $('#app').innerHTML = `<div class="wrap${book ? ' book-page' : ''}">
    <a class="back" href="${areaHref(area)}">← ${esc(area.title)}</a>
    <h1 class="place-title" style="margin-top:14px">${esc(entry.title)}</h1>
    ${blk.html}</div>`;
  blk.mount($('.eblock'));
}

// start (here rather than in app.js, so both files are loaded first)
refresh().then(route).catch((e) => { $('#app').innerHTML = `<div class="wrap"><div class="empty">Couldn’t load: ${esc(e.message)}</div></div>`; });

// ---------- extra sections of a trip page (e.g. Food) ----------
function extraModal(trip, extra, defaultPartId) {
  const m = modal(`<h2>${extra ? 'Rename or move this section' : 'New section on this trip'}</h2><form>
    <label>Name<input name="title" maxlength="60" required list="extraIdeas" value="${esc(extra ? extra.title : '')}" placeholder="e.g. Food"></label>
    ${partSelect(trip, extra ? extra.partId : defaultPartId)}
    <datalist id="extraIdeas"><option value="Food"><option value="Where we stayed"><option value="Tips"><option value="Getting around"></datalist>
    <div class="error"></div><div class="btns"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`);
  m.el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const json = { title: f.title.trim(), ...(f.partId !== undefined ? { partId: f.partId } : {}) };
    try {
      if (extra) await api(`/api/trips/${trip.id}/extras/${extra.id}`, { method: 'PUT', json });
      else await api(`/api/trips/${trip.id}/extras`, { method: 'POST', json });
      m.close(); await refresh(); route();
    } catch (err) { $('.error', m.el).textContent = err.message; }
  };
}

// One extra section: heading, notes, and a photo gallery with all the arranging tools. Returns { html, mount(root) }.
function extraBlock(trip, ex) {
  const ad = state.admin;
  const photos = trip.photos.filter((p) => p.extraId === ex.id);
  const gal = makeGallery({
    owner: ex, photos, layoutUrl: `/api/trips/${trip.id}/extras/${ex.id}/layout`, captionBase: `/api/trips/${trip.id}/photos`,
    openPhoto: (list, i) => lightbox(list, i, trip), ...tripMoveOpts(trip, ex.id),
  });
  const written = ex.layout && ex.layout.sections.some((s) => s.title || s.text || s.items.some((i) => i.textId));
  if (!ad && !photos.length && !ex.notes && !written) return { html: '', mount() {} }; // visitors never see an empty section
  const notesHtml = () => (ex.notes
    ? `<div class="place-notes">${rich(ex.notes)}</div>${ad ? '<button class="small eNotesEdit">✎ Edit notes</button>' : ''}`
    : (ad ? '<button class="primary small eNotesEdit">+ Write something</button>' : ''));
  const html = `<section class="extra" data-extra="${ex.id}">
    <div class="section-head"><h2>${esc(ex.title)}</h2></div>
    ${ad ? `<div class="toolbar"><button class="primary eAdd">+ Add photos</button><button class="eRename">${(trip.parts || []).length ? 'Rename / move to a part' : 'Rename'}</button><button class="danger eDel">Delete section</button></div>` : ''}
    <div class="notes-box eNotes">${notesHtml()}</div>
    ${ad && !photos.length ? '<div class="empty">No photos yet — click “+ Add photos”.</div>' : ''}${gal.html}
  </section>`;
  function mount(root) {
    gal.mount(root);
    if (!ad) return;
    const box = root.querySelector('.eNotes');
    box.addEventListener('click', (e) => {
      if (!e.target.closest('.eNotesEdit')) return;
      box.innerHTML = `<textarea placeholder="Write about it…">${esc(ex.notes)}</textarea>
        <div class="toolbar"><button class="primary small eNotesSave">Save</button><button class="small eNotesCancel">Cancel</button></div>`;
      const ta = box.querySelector('textarea'); attachFmt(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
      box.querySelector('.eNotesCancel').onclick = () => { box.innerHTML = notesHtml(); };
      box.querySelector('.eNotesSave').onclick = async () => {
        try { await api(`/api/trips/${trip.id}/extras/${ex.id}/notes`, { method: 'PUT', json: { notes: ta.value } }); await refresh(); route(); toast('Saved'); }
        catch (err) { toast(err.message); }
      };
    });
    root.querySelector('.eAdd').onclick = () => pickPhotos(trip, null, ex.id);
    root.querySelector('.eRename').onclick = () => extraModal(trip, ex);
    root.querySelector('.eDel').onclick = async () => {
      if (!confirm(`Delete the section “${ex.title}”? Its photos stay on the trip but won’t show on this page.`)) return;
      try { await api(`/api/trips/${trip.id}/extras/${ex.id}`, { method: 'DELETE' }); await refresh(); route(); } catch (err) { toast(err.message); }
    };
  }
  return { html, mount };
}


// ---------- Movies & Shows (the watchlist, kept on the site; titles looked up on TMDB) ----------
async function loadWatch() {
  try { const r = await fetch('/api/watchlist', { cache: 'no-store' }); if (r.ok) state.watch = await r.json(); } catch {}
  return state.watch;
}
const starText = (n) => (n ? '★'.repeat(n) + '<span class="wl-off">' + '★'.repeat(5 - n) + '</span>' : '');
function watchCard(it) {
  const seasons = it.kind === 'series' && it.seasons ? `${it.seasonsSeen ? `seen ${it.seasonsSeen} of ${it.seasons}` : `${it.seasons}`} season${it.seasons === 1 ? '' : 's'}` : '';
  const bits = [it.year, it.genre, seasons, it.seen && it.seenYear ? `seen ${it.seenYear}` : ''].filter(Boolean).join(' · ');
  const scores = [it.rt ? `RT ${it.rt}%` : '', it.imdb ? `IMDb ${it.imdb}` : '', it.score ? `TMDB ${it.score}` : ''].filter(Boolean).join(' · ');
  const small = it.poster ? it.poster.replace('/w342/', '/w154/') : '';
  const img = small ? `<img src="${esc(small)}" alt="" loading="lazy">` : '<span class="wl-noposter"></span>';
  const ad = state.admin;
  const title = it.tmdb ? `<a href="${esc(it.tmdb)}" target="_blank" rel="noopener">${esc(it.title)}</a>` : esc(it.title);
  return `<div class="wl-card" data-id="${esc(it.id)}"${it.overview ? ` title="${esc(it.overview)}"` : ''}>
    <div class="wl-poster">${img}</div>
    <div class="wl-body">
      <div class="wl-t">${title}${it.stars ? ` <span class="wl-stars" title="${it.stars} of 5">${starText(it.stars)}</span>` : ''}</div>
      ${bits ? `<div class="wl-m">${esc(bits)}</div>` : ''}
      ${it.where || scores ? `<div class="wl-m">${it.where ? `<span class="wl-where">${esc(it.where)}</span>` : ''}${scores ? `<span class="wl-scores">${esc(scores)}</span>` : ''}</div>` : ''}
      ${it.notes ? `<div class="wl-notes">(${esc(it.notes)})</div>` : ''}
    </div>
    ${ad ? `<div class="wl-ed">${it.seen ? '<button type="button" class="small" data-wl-seen title="Move back to Want to see">Not seen</button>' : '<button type="button" class="small" data-wl-seen title="Mark as seen">✓ Seen</button>'}<button type="button" class="small" data-wl-edit>Edit</button></div>` : ''}
  </div>`;
}

// Add or edit a title. Typing in the search box looks the title up on TMDB; picking one fills in the poster,
// year, genre, score, seasons and where to stream it.
function watchModal(it, defaultKind, onDone) {
  const isNew = !it;
  it = it || { kind: defaultKind || 'movie', seen: false, stars: 0, seasonsSeen: 0 };
  const genres = [...new Set([...(state.watch ? state.watch.items.map((i) => i.genre) : []), 'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Science Fiction', 'Thriller', 'War', 'Western'].filter(Boolean))].sort();
  const v = (k) => esc(it[k] ?? '');
  const m = modal(`<h2>${isNew ? 'Add a title' : 'Edit “' + esc(it.title) + '”'}</h2>
    <div class="wl-find"${isNew ? '' : ' hidden'}>
      <label>Look up a title<input type="search" class="wl-q" placeholder="Start typing a movie or series…" autocomplete="off"></label>
      <div class="wl-results"></div>
    </div>
    ${isNew ? '' : '<button type="button" class="small wl-refind">Look it up again (fix the poster or details)</button>'}
    <form class="wl-form">
      <div class="wl-head"><div class="wl-pv">${it.poster ? `<img src="${esc(it.poster)}" alt="">` : ''}</div><div class="wl-ov meta">${v('overview')}</div></div>
      <label class="check"><input type="checkbox" name="seen"${it.seen ? ' checked' : ''}> We’ve seen it</label>
      <div class="wl-row wl-seenyr"><label>Year we saw it <span class="hint">(this year if left blank)</span><input name="seenYear" inputmode="numeric" maxlength="4" value="${it.seen ? v('seenYear') : ''}" placeholder="${new Date().getFullYear()}"></label><span></span></div>
      <div class="wl-row wl-series"><label>Seasons we’ve seen<input name="seasonsSeen" inputmode="numeric" value="${it.seasonsSeen || ''}"></label><span></span></div>
      <div class="wl-rate"><span>Our rating</span> ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}">★</button>`).join('')} <button type="button" class="small" data-n="0">clear</button></div>
      <div class="wl-who"><span>Who wants it</span> ${['Evan', 'Caroline', 'Both'].map((w) => `<button type="button" class="small" data-who="${w}">${w}</button>`).join('')}</div>
      <label>Note <span class="hint">(how we heard about it, or anything else)</span><textarea name="notes" maxlength="1000" placeholder="e.g. Tia and Bryan loved it">${v('notes')}</textarea></label>
      <details class="wl-more"${isNew ? '' : ''}><summary>More details <span class="hint">(filled in for you)</span></summary>
        <label>Title<input name="title" maxlength="200" value="${v('title')}"></label>
        <div class="wl-row">
          <label>Type<select name="kind"><option value="movie"${it.kind === 'movie' ? ' selected' : ''}>Movie</option><option value="series"${it.kind === 'series' ? ' selected' : ''}>Series</option></select></label>
          <label>Year<input name="year" inputmode="numeric" maxlength="4" value="${v('year')}"></label>
          <label>Genre<input name="genre" list="wlGenres" maxlength="60" value="${v('genre')}"></label>
        </div>
        <datalist id="wlGenres">${genres.map((g) => `<option value="${esc(g)}">`).join('')}</datalist>
        <div class="wl-row">
          <label>Where to watch<input name="where" maxlength="80" value="${v('where')}"></label>
          <label class="wl-series">Seasons<input name="seasons" inputmode="numeric" value="${v('seasons')}"></label>
        </div>
        <div class="wl-row">
          <label>RT %<input name="rt" inputmode="numeric" value="${v('rt')}"></label>
          <label>IMDb<input name="imdb" inputmode="decimal" value="${v('imdb')}"></label>
          <label>TMDB score<input name="score" inputmode="decimal" value="${v('score')}"></label>
        </div>
        <input type="hidden" name="who" value="${v('who')}">
      </details>
      <div class="error"></div>
      <div class="btns">${isNew ? '' : '<button type="button" class="danger wl-del">Delete</button>'}<button type="button" data-close>Cancel</button><button class="primary">${isNew ? 'Add' : 'Save'}</button></div>
    </form>`);
  const el = m.el, form = $('.wl-form', el), extra = { tmdbId: it.tmdbId || null, posterPath: it.posterPath || '', overview: it.overview || '' };
  let stars = it.stars || 0;
  const paintStars = () => el.querySelectorAll('.wl-rate [data-n]').forEach((b) => b.classList.toggle('on', +b.dataset.n > 0 && +b.dataset.n <= stars));
  el.querySelectorAll('.wl-rate [data-n]').forEach((b) => (b.onclick = () => { stars = +b.dataset.n; paintStars(); }));
  paintStars();
  const showSeries = () => el.querySelectorAll('.wl-series').forEach((x) => (x.hidden = form.kind.value !== 'series'));
  const paintWho = () => el.querySelectorAll('[data-who]').forEach((b) => b.classList.toggle('on', b.dataset.who === form.who.value));
  el.querySelectorAll('[data-who]').forEach((b) => (b.onclick = () => { form.who.value = form.who.value === b.dataset.who ? '' : b.dataset.who; paintWho(); }));
  paintWho();
  form.kind.onchange = showSeries; showSeries();
  const showSeenYr = () => { $('.wl-seenyr', el).hidden = !form.seen.checked; };
  form.seen.addEventListener('change', showSeenYr); showSeenYr();
  const refind = $('.wl-refind', el);
  if (refind) refind.onclick = () => { $('.wl-find', el).hidden = false; refind.hidden = true; const q = $('.wl-q', el); q.value = it.title; q.focus(); search(); };

  // live search
  const q = $('.wl-q', el), box = $('.wl-results', el);
  let timer, seq = 0;
  async function search() {
    const text = q.value.trim(), mine = ++seq;
    if (text.length < 2) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="meta">Looking…</div>';
    try {
      const res = await api('/api/watchlist/search?q=' + encodeURIComponent(text));
      if (mine !== seq) return;
      box.innerHTML = res.length ? res.map((r, i) => `<button type="button" class="wl-hit" data-i="${i}">
          ${r.poster ? `<img src="${esc(r.poster)}" alt="">` : '<span class="wl-nop"></span>'}
          <span><b>${esc(r.title)}</b><br><span class="meta">${[r.kind === 'series' ? 'Series' : 'Movie', r.year, r.genre, r.score ? 'TMDB ' + r.score : ''].filter(Boolean).map(esc).join(' · ')}</span></span>
        </button>`).join('') : '<div class="meta">No matches. You can still fill in the details below.</div>';
      box.querySelectorAll('.wl-hit').forEach((b) => (b.onclick = () => pick(res[+b.dataset.i])));
    } catch (err) { if (mine === seq) box.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 350); };
  async function pick(r) {
    box.innerHTML = '<div class="meta">Getting the details…</div>';
    let d = r;
    try { d = await api(`/api/watchlist/details?kind=${r.kind}&id=${r.tmdbId}`); } catch {}
    const set = (k, val) => { if (val != null && val !== '') form[k].value = val; };
    form.title.value = d.title || r.title;
    form.kind.value = d.kind || r.kind; showSeries();
    set('year', d.year); set('genre', d.genre); set('score', d.score);
    if (d.kind === 'series') set('seasons', d.seasons);
    if (!form.where.value) set('where', d.where);
    extra.tmdbId = d.tmdbId; extra.posterPath = d.posterPath || ''; extra.overview = d.overview || '';
    $('.wl-pv', el).innerHTML = d.posterPath ? `<img src="https://image.tmdb.org/t/p/w342${esc(d.posterPath)}" alt="">` : '';
    $('.wl-ov', el).textContent = extra.overview;
    box.innerHTML = ''; $('.wl-find', el).hidden = true; if (refind) refind.hidden = false;
    $('[name=seen]', form).focus();
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    if (!f.title.trim()) { $('.error', el).textContent = 'Look up a title first (or type one under More details).'; return; }
    const body = { ...f, seen: !!f.seen, stars, ...extra };
    if (body.kind !== 'series') { body.seasons = ''; body.seasonsSeen = ''; }
    try {
      const saved = await api(isNew ? '/api/watchlist' : '/api/watchlist/' + it.id, { method: isNew ? 'POST' : 'PUT', json: body });
      m.close(); onDone(saved);
    } catch (err) { $('.error', el).textContent = err.message; }
  };
  const del = $('.wl-del', el);
  if (del) del.onclick = async () => {
    if (!confirmDel()) return;
    try { await api('/api/watchlist/' + it.id, { method: 'DELETE' }); m.close(); onDone(null, it.id); } catch (err) { $('.error', el).textContent = err.message; }
  };
  function confirmDel() { return del.dataset.sure ? true : ((del.dataset.sure = '1'), (del.textContent = 'Really delete?'), false); }
  if (isNew) q.focus();
}

// a list grouped by year, each year a heading that folds (the choice is remembered in this browser)
const wlOpenKey = 'wlOpenYears';
const wlOpenGet = () => { try { return JSON.parse(localStorage.getItem(wlOpenKey) || '{}'); } catch { return {}; } };
// A to Z, ignoring a leading "The", "A" or "An"
const sortTitle = (t) => String(t || '').replace(/^(the|a|an)\s+/i, '');
const byTitle = (a, b) => sortTitle(a.title).localeCompare(sortTitle(b.title), undefined, { sensitivity: 'base', numeric: true });
function azHtml(items) {
  if (!items.length) return '<div class="empty">Nothing here yet.</div>';
  return `<div class="wl-grid">${[...items].sort(byTitle).map(watchCard).join('')}</div>`;
}
function yearGroupsHtml(items, list) {
  if (!items.length) return '<div class="empty">Nothing here yet.</div>';
  const saved = wlOpenGet(), groups = new Map();
  for (const it of items) { const y = it.year || 0; if (!groups.has(y)) groups.set(y, []); groups.get(y).push(it); }
  return [...groups.entries()].sort((a, b) => (b[0] || -1) - (a[0] || -1)).map(([y, its]) => {
    const key = list + '|' + y, open = key in saved ? saved[key] : true;
    return `<details class="wl-yr" data-key="${key}"${open ? ' open' : ''}><summary>${y || 'Year unknown'} <span class="meta">${its.length}</span></summary>
      <div class="wl-grid">${its.map(watchCard).join('')}</div></details>`;
  }).join('');
}
function watchFolds(root) {
  root.querySelectorAll('.wl-yr').forEach((d) => d.addEventListener('toggle', () => {
    const o = wlOpenGet(); o[d.dataset.key] = d.open;
    try { localStorage.setItem(wlOpenKey, JSON.stringify(o)); } catch {}
  }));
}

async function renderWatchlist(area) {
  dropMap();
  const tab = /[?&]tab=series/.test(location.hash) ? 'series' : 'movie';
  $('#app').innerHTML = `<div class="wrap"><a class="back" href="#/">← Home</a><h1 class="place-title" style="margin-top:14px">${esc(area.title)}</h1><div class="empty">Loading…</div></div>`;
  const w = state.watch || (await loadWatch());
  if (!w || !w.ready) { $('#app .empty').textContent = (w && w.error) || 'The watchlist couldn’t be loaded.'; return; }
  const ad = state.admin;
  const list = w.items.filter((i) => i.kind === tab);
  const watching = tab === 'series' ? list.filter((i) => !i.seen && i.seasonsSeen > 0) : [];
  watching.sort(byTitle);
  const want = list.filter((i) => !i.seen && !watching.includes(i)).sort(byTitle);
  const seen = list.filter((i) => i.seen).sort(byTitle);
  const genres = [...new Set(list.map((i) => i.genre).filter(Boolean))].sort();
  const n = (k) => w.items.filter((i) => i.kind === k).length;
  $('#app').innerHTML = `<div class="wrap watchlist">
    <a class="back" href="#/">← Home</a>
    <h1 class="place-title" style="margin-top:14px">${esc(area.title)}</h1>
    <div class="wl-tabs">
      <a href="${areaHref(area)}" class="${tab === 'movie' ? 'on' : ''}">Movies <span>${n('movie')}</span></a>
      <a href="${areaHref(area)}?tab=series" class="${tab === 'series' ? 'on' : ''}">Series <span>${n('series')}</span></a>
      ${ad ? `<button type="button" class="primary wl-add">+ Add a ${tab === 'series' ? 'series' : 'movie'}</button>` : ''}
      ${genres.length > 1 ? `<select class="wl-genre" aria-label="Genre"><option value="">All genres</option>${genres.map((g) => `<option>${esc(g)}</option>`).join('')}</select>` : ''}
    </div>
    ${watching.length ? `<h2 class="wl-h">Watching <span class="meta">${watching.length}</span></h2>
    <div class="wl-grid" data-list="watching">${watching.map(watchCard).join('')}</div>` : ''}
    <h2 class="wl-h">Want to see <span class="meta">${want.length}</span></h2>
    <div class="wl-list" data-list="want">${azHtml(want)}</div>
    <h2 class="wl-h">Seen <span class="meta">${seen.length}</span></h2>
    <div class="wl-list" data-list="seen">${azHtml(seen)}</div>
    ${w.posters ? '<p class="meta wl-foot">Posters and details from <a href="https://www.themoviedb.org/" target="_blank" rel="noopener">TMDB</a>. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>' : ''}
  </div>`;
  const redraw = (saved, goneId) => {
    if (goneId) w.items = w.items.filter((i) => i.id !== goneId);
    else if (saved) { const i = w.items.findIndex((x) => x.id === saved.id); if (i >= 0) w.items[i] = saved; else w.items.unshift(saved); }
    if (saved && saved.kind !== tab) location.hash = areaHref(area) + (saved.kind === 'series' ? '?tab=series' : '');
    else renderWatchlist(area);
  };
  const addBtn = $('.wl-add');
  if (addBtn) addBtn.onclick = () => watchModal(null, tab, redraw);
  $('#app').onclick = async (e) => {
    const card = e.target.closest('.wl-card');
    if (!card || !ad) return;
    const it = w.items.find((i) => i.id === card.dataset.id);
    if (!it) return;
    if (e.target.closest('[data-wl-edit]')) watchModal(it, tab, redraw);
    else if (e.target.closest('[data-wl-seen]')) {
      try {
        const body = { seen: !it.seen };
        if (!it.seen && it.kind === 'series' && it.seasons) body.seasonsSeen = it.seasons;
        redraw(await api('/api/watchlist/' + it.id, { method: 'PUT', json: body }));
        toast(it.seen ? `“${it.title}” moved back to Want to see.` : `“${it.title}” moved to Seen. Click Edit to give it stars.`);
      } catch (err) { toast(err.message); }
    }
  };
  watchFolds($('#app'));
  document.querySelectorAll('[data-fold]').forEach((b) => (b.onclick = () => document.querySelectorAll('.wl-yr').forEach((d) => { if (d.open !== (b.dataset.fold === '1')) d.open = b.dataset.fold === '1'; })));
  const sel = $('.wl-genre');
  if (sel) sel.onchange = () => {
    const g = sel.value, f = (src) => src.filter((i) => !g || i.genre === g);
    const wg = $('[data-list=watching]');
    if (wg) wg.innerHTML = f(watching).map(watchCard).join('') || '<div class="empty">None in this genre.</div>';
    for (const [k, src] of [['want', want], ['seen', seen]]) { const box = $(`[data-list=${k}]`); box.innerHTML = azHtml(f(src)); }
  };
}
