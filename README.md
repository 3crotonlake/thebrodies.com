# thebrodies.com — how it fits together

Last checked: December 7, 2026.

## Where everything lives

| What | Where | Notes |
|---|---|---|
| Trips, cocktails (text, photo lists) | Cloudflare **Workers KV** → namespace `thebrodies-content` | Keys `trip:<slug>`, `trips:index`, `cocktail:<slug>`, `cocktails:index` |
| Photos and videos | Cloudflare **R2** → bucket `thebrodies-images` | Served at `thebrodies.com/images/...` |
| The editor (admin page) | KV key **`admin:html`** | Copy in this repo: `admin.html` |
| The site's engine (pages, API, uploads) | Cloudflare Worker **`thebrodies-worker`** | Copy in this repo: `worker/worker.js` |
| Older static pages (fallback) | Cloudflare Pages project `thebrodies` | Most pages are now built live by the Worker |

**This repo is the master copy of the code.** The trips and photos themselves live only in Cloudflare.

## Making a change

1. Edit `admin.html` or `worker/worker.js` here and commit/push to GitHub.
2. Publish it to Cloudflare (not automatic yet):
   - **Editor** (`admin.html`): Cloudflare dashboard → Storage & databases → Workers KV → `thebrodies-content` → key `admin:html` → edit, paste the whole file, save.
   - **Worker** (`worker/worker.js`): Workers & Pages → `thebrodies-worker` → Edit code → paste → Deploy.
3. Open thebrodies.com/admin and check it.

## Known to-dos

- **The editor has no real login.** `authenticate()` in the Worker always returns true, so anyone who finds the API could edit or delete content. Plan: put `/admin` and `/api/*` behind Cloudflare Access (free; emails Evan and Caroline a sign-in code).
- Make publishing automatic (Cloudflare builds from GitHub) so step 2 goes away.

## Change log

- 2026-12-07 — Snapshotted live Worker + editor into this repo. Editor: notes boxes are bigger, darker, grow as you type, and have a ⤢ button that opens a full-screen editor (Caroline's request).
