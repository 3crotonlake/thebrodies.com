# The new thebrodies.com — how it's set up

Built from Charlotte's ember.casa (copied with her OK), changed for the Brodies:

- **Photos and videos** stay in the same Cloudflare R2 bucket the old site used (`thebrodies-images`),
  so every old photo keeps working and nothing is re-uploaded. Big videos upload in chunks.
- **Add photos** offers *From this computer or phone* or *From Google Photos*.
- **Writing boxes** grow as you type, and ⤢ opens a big editor.
- **Trips and pages** live in a small Cloudflare database (D1) called `brodies-db`.
- **Import from old site** (in Editing mode) copies the old trips and cocktails across. The old site is not changed.

| Piece | Where |
|---|---|
| Code | GitHub `3crotonlake/thebrodies.com`, folder `site/` |
| The running site | Cloudflare Worker `thebrodies-site` (rebuilds itself ~1 minute after a push to GitHub) |
| Trips, pages, sections | D1 database `brodies-db` |
| Photos and videos | R2 bucket `thebrodies-images`, served at `/images/...` |
| Who can edit | Cloudflare Access (emailed code) for Evan and Caroline |

---

## One-time setup in Cloudflare

1. **Database:** Storage & databases → D1 → **Create** → name `brodies-db`. Copy its **Database ID** into
   `wrangler.toml` (`database_id`). It isn't a secret.
2. **Old trips (for the import):** Storage & databases → Workers KV → `thebrodies-content` → copy its **ID** into
   `wrangler.toml` (`OLDKV` → `id`).
3. **The Worker:** Workers & Pages → Create → **Import a repository** → `3crotonlake/thebrodies.com`.
   - Project name: `thebrodies-site` (must match `name` in `wrangler.toml`)
   - **Root directory:** `site`
   - Build command: empty · Deploy command: `npx wrangler deploy`
4. **Test address:** the Worker → Settings → Domains & Routes → Add → Custom domain → `new.thebrodies.com`.
   Turn **workers.dev** and **Preview URLs** off.
5. **Picture resizing:** thebrodies.com (the domain) → Images → **Transformations** → enable for this zone.
   (Makes pages fast and shows iPhone HEIC photos and video thumbnails. If it's off, set `RESIZE = "0"` in `wrangler.toml`.)
6. **Login (Access):** Zero Trust → Access → Applications → Add → Self-hosted:
   domain `new.thebrodies.com`, path `admin*`, policy **Evan and Caroline**.
   Then copy the app's **Application Audience (AUD) tag**, and in the Worker → Settings → Variables and Secrets add (as Secret):
   - `ACCESS_TEAM_DOMAIN` = `royal-star-6d57.cloudflareaccess.com`
   - `ACCESS_AUD` = the AUD tag
7. **Google Photos button:** Google Cloud console → APIs & Services → Credentials → the OAuth client used by the old
   site → add `https://new.thebrodies.com` (and later `https://thebrodies.com`) under **Authorized JavaScript origins**.

## Going live (later)
When the new site looks right: move the custom domain `thebrodies.com` from the old Worker to `thebrodies-site`,
update the Access application to `thebrodies.com/admin*`, and set `DELETE_FILES = "1"` in `wrangler.toml`
(until then, deleting a photo on the new site leaves the file in place, because the old site still uses it).

## Changing the site
Edit the code in `site/`, commit and push. Cloudflare rebuilds in about a minute. Open a **new tab** afterwards.

## Trying it on a computer first
```
cd site
npm install
echo DEV_ADMIN=1 > .dev.vars
npm run dev
```
Opens at http://localhost:8788 with its own empty test database and storage. `npm test` runs the quick checks;
`node test/api.test.js` runs the full checks while the dev server is running (set `ADMIN_PASSWORD` in `.dev.vars` for those).

## Backups
```
npx wrangler d1 export brodies-db --remote --output=backup.sql
```
About once a month; keep the file somewhere safe (not in the GitHub folder). Photos stay in R2 (keep originals in Google Photos too).
