// How a gallery's photos are arranged: sections, each with a title, some text, and photos in order.
// A section can be a sub-section (level 2: a smaller heading, indented) or text only (no photos).
// A section can be a sub-section (level 2: a smaller heading, indented) or text only (no photos).
// A grid can also hold small text boxes ({ textId, text, w, h }) that sit between the photos.
// Each photo has a size (columns x rows, 1-3) and a crop (which part of the picture its tile shows).
// Used for a trip place's photos and for the photos of an entry in the extra site sections.
import { str, uuid, cropVal } from './util.js';

const MAX_SPAN = 3;

// validIds = the ids of the photos that belong to this gallery (anything else is ignored; each photo counts once)
export function cleanLayout(validIds, sections) {
  const used = new Set();
  const span = (v) => Math.min(MAX_SPAN, Math.max(1, Math.round(Number(v)) || 1));
  const out = [];
  for (const s of (Array.isArray(sections) ? sections : []).slice(0, 30)) {
    if (!s || typeof s !== 'object') continue;
    const textOnly = s.textOnly === true; // a block of words with no photo grid
    const items = [];
    for (const it of (textOnly ? [] : Array.isArray(s.items) ? s.items : []).slice(0, 400)) {
      if (it && typeof it.textId === 'string' && /^[\w-]{4,64}$/.test(it.textId)) { // a little text box that sits in the grid like a photo
        const text = str(it.text, 2000);
        if (text && !used.has(it.textId)) { used.add(it.textId); items.push({ textId: it.textId, text, w: span(it.w), h: span(it.h) }); }
        continue;
      }
      const photoId = it && it.photoId;
      if (!validIds.has(photoId) || used.has(photoId)) continue;
      used.add(photoId);
      const z = Number(it.zoom); // how far the photo is zoomed inside its tile (1 = fills the tile)
      items.push({ photoId, w: span(it.w), h: span(it.h), crop: cropVal(it.crop), zoom: Number.isFinite(z) ? Math.min(3, Math.max(1, Math.round(z * 100) / 100)) : 1 });
    }
    const title = str(s.title, 120), text = str(s.text, 5000);
    if (!items.length && !title && !text) continue; // empty sections disappear
    out.push({ id: typeof s.id === 'string' && /^[\w-]{4,64}$/.test(s.id) ? s.id : uuid(), title, text, level: s.level === 2 ? 2 : 1, textOnly, items });
  }
  return { sections: out };
}

// remove one photo from an arrangement (used when a photo is deleted)
export function dropFromLayout(layout, photoId) {
  if (layout && layout.sections) layout.sections.forEach((sec) => { sec.items = sec.items.filter((i) => i.photoId !== photoId); });
}
