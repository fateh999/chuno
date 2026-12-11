# Chuno

**Families swipe. You get the album picks.**

Chuno is a photo selection tool for wedding photographers. You upload a wedding, send the family one WhatsApp link, and everyone picks their favourite photos on their own phones. You get back a clean list of picks to start the album.

Self-hosted, open source (AGPL), one Docker image.

> ⚠️ **Chuno is being built right now.** Nothing here is ready to use yet. Follow progress in [ROADMAP.md](ROADMAP.md).

---

## What it does

**For the photographer**
- Drop an event folder. Subfolders become functions (Haldi, Mehendi, Wedding, Reception…).
- Photos are resized in your browser before upload. A 38 GB wedding uploads as about 0.6 GB.
- Uploads pause, resume after closing the tab, and retry on bad internet.
- Your logo, colours and WhatsApp number on every client link.
- An on-screen watermark over every photo.
- See each family's progress, and get notified when they submit.
- Reopen a selection if the family wants changes.
- Copy the picked originals into a new folder in one click (Chrome and Edge on a computer). Your original folder is never changed.
- Or export the picks as a CSV, plus copyable instructions for an AI assistant to copy the originals.
- Invite your team: owner, admin and member roles.

**For the family**
- No app to install. The link opens in the phone's browser.
- Swipe: Keep, Maybe or Skip. Undo any time.
- The whole family picks together from different phones, into one shared selection.
- The album limit counts everyone's picks.
- Picks save on the phone first, so bad internet never loses them.
- Review picks in a grid, then submit.
- Download photos, only if you allow it.

---

## How it works

```
Photographer's browser ──resize──► your bucket (R2 / S3)
                                       ▲
Family's phone ─────signed links───────┘
        │
        └──picks──► Chuno server (Go) ──► Postgres
```

- Photos never pass through the Chuno server. Browsers upload to and load from your bucket using signed links.
- The bucket stays private.
- Two sizes are stored per photo: 400 px (grid) and 1600 px (swipe). 3000 px is optional per gallery.
- Your original files never leave your computer.

---

## Privacy

- Originals stay on your computer. Only resized copies are uploaded.
- Every gallery has its own private, unguessable link, with an optional PIN.
- No face recognition. No AI training on photos. Ever.
- Photos are deleted automatically: 7 days after the family submits, or 14 days after the link expires, whichever comes first. Picks and exports are kept.

---

## What you need

- A server that runs Docker (Railway, DigitalOcean, any VPS)
- Postgres
- An S3-compatible bucket. Cloudflare R2 is recommended, because it has no download fees.

## Deploy

> These buttons will work once v1 ships.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/TEMPLATE_CODE?utm_medium=integration&utm_source=button&utm_campaign=chuno)
[![Deploy to DigitalOcean](https://www.deploytodo.com/do-btn-blue.svg)](https://cloud.digitalocean.com/apps/new?repo=https://github.com/fateh999/chuno/tree/main)

- **Railway:** the fewest steps. The Hobby plan is enough for one studio.
- **DigitalOcean App Platform:** the app plus a dev database. Chuno's nightly backups cover the database.
- **Your own server:** Docker Compose with Caddy for HTTPS, in [`deploy/vps`](deploy/vps).

[docs/deploy.md](docs/deploy.md) has the steps for each, how to set up a Cloudflare R2 bucket with a key for that bucket only, and how to update.

## Quick start

> These steps will work once v1 ships.

```bash
docker run -d -p 8080:8080 \
  -e BASE_URL=https://photos.yourstudio.com \
  -e DATABASE_URL=postgres://user:pass@host:5432/chuno \
  -e SECRET_KEY=$(openssl rand -hex 32) \
  ghcr.io/fateh999/chuno:latest
```

1. Open your `BASE_URL`.
2. Enter the setup code printed in the server logs.
3. Create the owner account.
4. Connect your bucket in **Settings → Storage**.
5. Create your first gallery.

One install = one studio.

## Need help setting it up?

- **Free:** ask in GitHub Discussions.
- **Paid setup:** we set Chuno up for you, on your own server account. We connect your bucket and your domain (for example `photos.yourstudio.com`), check that backups run, and finish with a short handover call. One-time fee, and you own everything. [Request setup](#)

Setup help covers the install only. After that, updates and running the server are up to you.

## Settings

Every setting is an environment variable. A bad or missing required value stops the app with a one-line message. See `.env.example` for a comment on each.

## Storage

Photos live in your own private S3-compatible bucket. They never pass through the Chuno server: browsers upload straight to the bucket and phones load straight from it, with signed links.

- Set the bucket with the `S3_*` variables, or connect it in **Settings → Storage**. The connection test writes, reads and deletes a small file under `STORAGE_PREFIX`, and refuses a bucket anyone can read.
- `S3_ENDPOINT` is the bucket's S3 API address, with no bucket or path after it. Links are always signed on it.
- Keep the bucket private. There is no public-link option.
- Give the access key read, write and delete on that bucket only.
- Browsers upload with `PUT` straight to the bucket, so the bucket must allow your `BASE_URL` origin. See [Bucket CORS](#bucket-cors).
- Keys entered in the app are encrypted with `SECRET_KEY`. If you change `SECRET_KEY`, enter them again.
- Changing storage only affects new galleries. Older galleries keep using the bucket they were made with.

### Bucket CORS

Browsers upload straight to the bucket (the logo now, photos later), so the bucket must allow requests from your Chuno address. Set this CORS rule on the bucket, with your `BASE_URL` as the origin:

```json
[
  {
    "AllowedOrigins": ["https://photos.example.com"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Cloudflare R2 and Amazon S3 take this JSON in the bucket's CORS settings. MinIO has no per-bucket CORS: set `MINIO_API_CORS_ALLOW_ORIGIN` to your `BASE_URL` instead (`docker-compose.yml` does this for local development). Without the rule, uploads fail in the browser with a CORS error.

## Branding

**Settings → Branding** (owner only) sets the studio name, logo, theme colour, WhatsApp number for "Message studio" buttons, and whether the dashboard uses the theme too. The client link address is `BASE_URL`.

- The logo (PNG or SVG, up to 1 MB) is kept in your bucket, so it needs storage. The browser uploads it straight to the bucket; on save the server reads it back once to check it. SVGs with scripts, event handlers, embedded pages or outside links are refused.
- The app only shows the logo as an image, where an SVG can't run code, and its signed link makes the bucket send it as a download if someone opens it on its own.
- One colour builds the whole theme. Colours too light for white text (like pure yellow or white) are darkened just enough to stay readable.

| Variable | Default | What it does |
|---|---|---|
| `BASE_URL` | required | Public address of the install |
| `DATABASE_URL` | required | Postgres connection |
| `SECRET_KEY` | required | Encrypts stored keys and signs sessions |
| `DB_SCHEMA` | `public` | Postgres schema to use |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | — | Photo storage (can also be set in the app) |
| `STORAGE_PREFIX` | empty | Folder inside the bucket |
| `STORAGE_SETTINGS_EDITABLE` | `true` | Show storage settings in the app |
| `UPDATE_CHECK` | `true` | Check for new versions daily |
| `BACKUPS_ENABLED` | `true` | Nightly backups to the bucket |
| `SETUP_CODE_ENABLED` | `true` | First-run owner setup and owner recovery with a code from the logs |
| `MAX_ACTIVE_GALLERIES` | no limit | Limit on open galleries |
| `MAX_STORAGE_GB` | no limit | Limit on stored photos |
| `TRUSTED_PROXY` | `false` | Trust `X-Forwarded-*` headers (behind a proxy) |
| `SITE_NOTICE` | empty | Banner text shown on every page |

## Owner forgot the password

1. On the login page, choose **Owner? Recover with your setup code**.
2. Choose **Print a new setup code**. A new code appears in the server logs as a `WARN` line with `setup_code`. It works once, for 15 minutes. Asking again prints another code without cancelling earlier ones, so someone else pressing the button can't lock you out; use any code from the last 15 minutes. At most 20 codes wait at once.
3. Enter the code and a new password. Every device signed in as the owner is logged out, and every other waiting code stops working.

The recovery link only shows when `SETUP_CODE_ENABLED` is `true`. If you set it to `false`, recover like this: set `SETUP_CODE_ENABLED=true`, restart, follow the steps above, then set it back to `false` and restart. Once an owner exists, turning it on only opens recovery; it never allows a second setup.

Team members who forget their password ask the owner for a reset link.

## Updating

- Pull the new image and restart. Database migrations run automatically. Steps for each host: [docs/deploy.md](docs/deploy.md#how-to-update).
- Migrations only add, so the old and new versions both work during an update.
- Owners see a banner in the app when a new version is out.
- Versions: `v1.3.1` = fixes, `v1.4.0` = new features, `v2.0.0` = breaking changes (release notes say what to do).

## Backups

- Chuno saves a backup of your data to your bucket every night and keeps the last 14.
- Restore from **Settings → Backups**, or on a fresh install.

---

## Development

**You need:** Go, Node, Docker.

```bash
cp .env.example .env   # then set the local values below
docker compose up -d   # Postgres + MinIO, with the bucket chuno-dev
make dev               # migrations, then Go (air) + Vite with live reload
make seed              # a demo gallery with sample photos
```

Open `http://localhost:5173`. Vite serves the app there and passes `/api` to Go on `:8080`. Ctrl-C stops both.

Local values for `.env`, matching `docker-compose.yml`:

```bash
BASE_URL=http://localhost:5173
DATABASE_URL=postgres://chuno:chuno@localhost:5432/chuno?sslmode=disable
SECRET_KEY=            # openssl rand -hex 32
S3_ENDPOINT=http://localhost:9000
S3_BUCKET=chuno-dev
S3_ACCESS_KEY_ID=chuno
S3_SECRET_ACCESS_KEY=chuno-dev-secret
TEST_DATABASE_URL=postgres://chuno:chuno@localhost:5432/chuno?sslmode=disable
TEST_S3_ENDPOINT=http://localhost:9000
TEST_S3_BUCKET=chuno-dev
TEST_S3_ACCESS_KEY_ID=chuno
TEST_S3_SECRET_ACCESS_KEY=chuno-dev-secret
```

The MinIO console is at `http://localhost:9001` (user `chuno`, password `chuno-dev-secret`). `docker compose down -v` wipes the local data.

To build the image yourself: `docker build -t chuno .` A pushed `v*` tag publishes `ghcr.io/<owner>/chuno` and a GitHub Release (`.github/workflows/release.yml`).

Other commands: `make run`, `make test`, `make lint`, `make build`.

**Tech:** Go (chi, pgx, sqlc, goose) · Postgres · React + Vite + TypeScript, built into the Go binary · distroless Docker image on GHCR.

## Contributing

- [ROADMAP.md](ROADMAP.md) is the checklist. One checkbox = one issue = one PR.
- Every PR is a vertical slice (backend, screen and tests together) and ends with something you can try.
- Design: https://claude.ai/artifact/UXtyJD81z81nrAHf3WzwZd
- Read [CLAUDE.md](CLAUDE.md) for the rules before you start.
- Outside contributors sign a CLA before we merge.

## License

[AGPL-3.0](LICENSE)
