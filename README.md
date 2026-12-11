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

- **Free:** ask in [GitHub Discussions](https://github.com/fateh999/chuno/discussions).
- **Paid setup:** we set Chuno up for you, on your own server account. We connect your bucket and your domain (for example `photos.yourstudio.com`), check that backups run, and finish with a short handover call. One-time fee, and you own everything. To ask for it, start a discussion titled "Paid setup".

Setup help covers the install only. After that, updates and running the server are up to you.

## Docs

- [Deploy](docs/deploy.md): Railway, DigitalOcean or your own server, and the R2 bucket.
- [Storage](docs/storage.md): what the bucket needs, CORS, and changing storage.
- [Settings](docs/settings.md): every environment variable.
- [Backups and restore](docs/backups.md): nightly backups, undoing a mistake, moving servers.
- [Updating](docs/updating.md): new versions, and how to update on each host.
- [Running your studio](docs/studio.md): team roles, branding, watermark, and owner password recovery.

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
