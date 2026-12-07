# Putting the site online (ember.casa) — step by step

This is the same recipe as thebrodies.com: **GitHub** holds the code, **Cloudflare** runs the site for free,
**Cloudinary** stores the photos, and Cloudflare also sells you the domain. The trips themselves live in
**Cloudflare D1**, a small free database, so no computer of yours has to stay on.

The site is a Cloudflare **Worker** (our small API) that also serves the pages in `public/`.
Settings live in `wrangler.toml`; secrets (passwords and keys) live in the Cloudflare dashboard, never in GitHub.

| Piece | Cost |
|---|---|
| Cloudflare Worker + D1 | free tier |
| Cloudinary (photos) | free plan: 25 "credits" a month, shared by storage, viewing and resizing |
| GitHub (private repo) | free |
| Domain ember.casa (Cloudflare Registrar) | about the wholesale price per year; check the price when you buy |

---

## 1. Cloudinary account  ✅ done
Your three values (Cloud name, API Key, API Secret) are in `cloudflare/.dev.vars` for local testing.
You'll paste the same three into Cloudflare in step 5. Never put the secret in chat, email or GitHub.

## 2. Code on GitHub  ✅ done
`https://github.com/CharEmber/ember.casa` (private). To send a later change:
```
git add -A
git commit -m "What I changed"
git push
```
(Because you have a work GitHub login saved on this computer, git needs to be told to use CharEmber. This repo is
already set up for that; pushing asks for a CharEmber token. Ask Claude to do pushes for you if that gets fiddly.)

## 3. The database  ✅ created
In Cloudflare: **Storage & databases → D1 SQLite Database → ember-db**. Copy its **Database ID** (a long code
like `1a2b3c4d-...`) and paste it into `wrangler.toml` in place of `PASTE-YOUR-D1-DATABASE-ID-HERE`, then
commit and push. (Claude can do this for you if you send the ID. It isn't a secret.)

## 4. Create the Worker from GitHub
Cloudflare → **Compute → Workers & Pages → Create application → Import a repository** → authorize GitHub for
**only** the `ember.casa` repo → select it. On the setup page:

- **Project name:** `ember-casa` (must match `name` in `wrangler.toml`)
- **Build command:** leave empty
- **Deploy command:** `npx wrangler deploy` (the default)
- **Protect with Cloudflare Access:** leave **OFF** (that would hide the whole site from visitors; we only protect /admin, in step 9)

Click **Deploy**. The first deploy gives you an address like `ember-casa.yourname.workers.dev`.

## 5. Add your secrets
In the new project: **Settings → Variables and Secrets → Add**. Add each one with type **Secret**:

| Name | Value |
|---|---|
| `CLOUDINARY_CLOUD_NAME` | from step 1 |
| `CLOUDINARY_API_KEY` | from step 1 |
| `CLOUDINARY_API_SECRET` | from step 1 |
| `ADMIN_PASSWORD` | a **long** password for editing (a few random words is good) |
| `SESSION_SECRET` | any long random text (mash the keyboard for 40+ characters) |
| `SITE_PASSWORD` | *(optional)* a password people must enter before they can see any trips. Leave it out for a public site. It is separate from `ADMIN_PASSWORD`: this one only lets people look, never edit. |

Adding secrets updates the site right away (if it asks, choose **Deploy**).
Cloudflare's dashboard wording changes now and then; if a menu has moved, search the dashboard for the setting's name.

**About the site password:** with `SITE_PASSWORD` set, strangers see only a password page and none of your trips. Admins (you) don’t need it. Visitors stay signed in for 30 days on that browser. To change it, edit the secret and it applies at once. Two honest limits: a short password can be guessed (the site slows guessing down but doesn’t lock anyone out), and the photo files themselves live on Cloudinary at long, unguessable addresses, so someone who is *given* a direct photo link could still open that one photo.

## 6. Move your trips and photos across
Do this last, right before you go live, so it includes everything you've entered. It only *reads* your old
`data` and `uploads` folders. In a terminal in the `cloudflare` folder:

```
npx wrangler login
node scripts/import-local-data.js
npx wrangler d1 execute ember-db --remote --file=import.sql
```
- `wrangler login` opens a browser: sign in to the **Cloudflare account that owns the site**.
- The second command uploads your photos to Cloudinary and writes `import.sql`.
- The third loads your trips into the online database. **It replaces whatever is in the online database**, so
  only run it for the first import (or when you deliberately want to overwrite).

## 7. Buy the domain and connect it
1. Cloudflare → **Domain Registration → Register Domains** → search `ember.casa` → buy it.
2. Your Worker → **Settings → Domains & Routes → Add → Custom domain** → `ember.casa`. Because the domain is
   already in Cloudflare it creates the DNS record and the HTTPS padlock for you; give it a few minutes.
3. Optional: also add `www.ember.casa`.

## 8. Check it works
- Open `https://ember.casa` on your phone **off your home wifi**. You should see the trips and the map.
- Click **Admin login**, enter your password, add a photo to a place, then reload. If the photo shows, uploads work.
- Try an iPhone photo (HEIC) and one big photo. If a photo looks sideways, tell Claude (it's a small fix).

## 9. Optional, later: log in with an emailed code instead of a password (like thebrodies.com)
1. Cloudflare → **Zero Trust → Access → Applications → Add → Self-hosted**.
   Application domain: `ember.casa`, path `admin*` (with the star). Policy: **Allow** → Emails → your email address.
2. Open the application and copy its **Application Audience (AUD) tag**. Your team name is in Zero Trust
   settings (it looks like `yourname.cloudflareaccess.com`).
3. In the Worker's **Variables and Secrets** add `ACCESS_TEAM_DOMAIN` (e.g. `yourname.cloudflareaccess.com`)
   and `ACCESS_AUD` (the tag).
4. The login window now offers **Sign in with an emailed code**. To make it the *only* way, delete the
   `ADMIN_PASSWORD` secret. You can add a second person by adding their email to the Access policy.
   If visiting `ember.casa/admin` doesn't ask you to sign in, tell Claude.

## The sections of the site
The front page has a card for each section: **Our Travels** (trips and the map), **Year Wrapped** (a page for each year) and **Travis’ Projects** (one long page). When logged in as admin, **Edit sections** on the front page renames, reorders, adds or removes sections (removing one deletes its pages and photos). Their content is kept in the same D1 database, in an `entries` table the site creates by itself.

## Backups
- **Photos** stay in Cloudinary. Keep the originals in Google Photos too.
- **Trips and text** (in the `cloudflare` folder):
  ```
  npx wrangler d1 export ember-db --remote --output=backup.sql
  ```
  Do this about once a month and keep the file somewhere safe (not in the GitHub folder). Cloudflare D1 also
  keeps recent history you can roll back to; look up "D1 Time Travel" if you ever need it.

## Changing the site later
Edit the code, then `git add -A`, `git commit -m "…"`, `git push`. Cloudflare rebuilds in about a minute.
Open the site in a **new tab** after a deploy; the old page can be cached.

## Trying it on your own computer first
```
npm install
npm run dev
```
Opens at http://localhost:8788 with its own private test database. The password there is whatever
`ADMIN_PASSWORD` says in `.dev.vars`. Run the checks with `npm test` (and `node test/api.test.js` while the
server is running). After you edit `.dev.vars`, stop the server (Ctrl-C) and start it again.

## Troubleshooting
- **"The database isn't connected yet"** → `database_id` in `wrangler.toml` is still the placeholder (step 3), or the change hasn't been pushed.
- **"Photo storage isn't set up yet"** → the three `CLOUDINARY_...` secrets are missing in Cloudflare (step 5).
- **Can't log in** → check the `ADMIN_PASSWORD` secret in Cloudflare (it is case-sensitive).
- **Photos show as broken pictures** → the `CLOUDINARY_CLOUD_NAME` is wrong or empty.
- **"File size too large"** → Cloudinary's free plan caps a single photo (about 10 MB). Phone photos are usually well under;
  the site shrinks big non-HEIC photos in the browser first.
- **The deploy failed** → open the build log in Cloudflare (Deployments or Builds) and tell Claude the last red lines.
