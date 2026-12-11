# Chuno

**Families swipe. You get the album picks.**

Chuno is a photo selection tool for wedding photographers. You upload a wedding, send the family one WhatsApp link, and everyone picks their favourite photos on their own phones. You get back one shared list of picks to start the album.

Self-hosted, open source (AGPL), one Docker image. One install = one studio.

> [!NOTE]
> **Chuno isn't released yet.** Most of v1 is built; the last pieces are listed under [Coming in v1](#coming-in-v1). The deploy buttons and the Docker image work once v1 ships. Follow progress in [ROADMAP.md](ROADMAP.md).

<p>
  <img src="docs/images/client-welcome-390.webp" alt="The family opens the link: the studio's logo, the couple's names and Start selecting" width="32%">
  <img src="docs/images/client-swipe-390.webp" alt="Swiping on a phone: skip, Maybe or keep, with the album limit at the top" width="32%">
  <img src="docs/images/client-review-390.webp" alt="Review your picks: a grid of the family's picks, then Submit selection" width="32%">
</p>
<p>
  <img src="docs/images/dashboard-1280.webp" alt="The photographer's dashboard: galleries with their status and picks so far" width="49%">
  <img src="docs/images/gallery-1280.webp" alt="A gallery page: photos by function, and the client link with Send on WhatsApp" width="49%">
</p>

## What it does

**For the photographer**
- Drop an event folder. Subfolders become functions (Haldi, Mehendi, Wedding, Reception…).
- Photos are resized in your browser before upload. A 38 GB wedding uploads as about 0.6 GB.
- Uploads pause, resume after closing the tab, and retry on bad internet.
- Send the client link on WhatsApp. Add a PIN if you like. Links expire, and you can extend them.
- Your logo, colours and WhatsApp number on every client link.
- An on-screen watermark over every photo. The files stay clean.
- See how many photos each family has picked, and a **New** badge when they submit.
- Reopen a selection if the family wants changes.
- Invite your team as editors or uploaders.
- Nightly backups to your bucket, with restore in the app.
- Photos are removed from your bucket automatically once the selection is done (see [Privacy](#privacy)), so storage stays small.
- A banner tells the owner when a new version is out.

**For the family**
- No app to install. The link opens in the phone's browser.
- Swipe: Keep, Maybe or Skip. Undo any time.
- The whole family picks together from different phones, into one shared selection.
- The album limit counts everyone's picks.
- Picks save on the phone first, so bad internet never loses them.
- Review picks in a grid, zoom in full screen, then submit.

### Coming in v1

These are planned for v1 and not built yet:

- Export the picks as a CSV, plus copyable instructions for an AI assistant to copy the originals.
- Copy the picked originals into a new folder in one click (Chrome and Edge on a computer). Your original folder is never changed.
- Preview a gallery as the client sees it.
- Selection progress for each family: picked, maybe, how much they've seen, last activity.
- Downloads for the family, only if you allow them.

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

## Privacy

- Originals stay on your computer. Only resized copies are uploaded.
- Every gallery has its own private, unguessable link, with an optional PIN.
- No face recognition. No AI training on photos. Ever.
- Photos are deleted from your bucket automatically, 7 days after the family submits or 14 days after the link expires, whichever comes first. Picks are kept.

## Deploy

> [!NOTE]
> These buttons will work once v1 ships.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/TEMPLATE_CODE?utm_medium=integration&utm_source=button&utm_campaign=chuno)
[![Deploy to DigitalOcean](https://www.deploytodo.com/do-btn-blue.svg)](https://cloud.digitalocean.com/apps/new?repo=https://github.com/fateh999/chuno/tree/main)

You need three things: somewhere to run the Docker image, a Postgres database, and an S3-compatible bucket for photos. Cloudflare R2 is recommended for the bucket, because it has no download fees.

| Path | Good for | You get |
|---|---|---|
| **Railway** | The fewest steps | Chuno and Postgres, HTTPS included |
| **DigitalOcean App Platform** | A managed app on DigitalOcean | Chuno and a dev database, HTTPS included |
| **Your own server (VPS)** | Any server with Docker | Chuno, Postgres and Caddy for HTTPS, from [`deploy/vps`](deploy/vps) |

**[docs/deploy.md](docs/deploy.md) has the full steps**, including the R2 bucket with a key for that bucket only.

After deploying:

1. Open your Chuno address. It shows the Setup screen.
2. Enter the setup code from the server logs, then your studio name, email and a password. This is the owner account.
3. Connect your bucket in **Settings → Storage**, if you didn't set the `S3_` settings.
4. Add your logo and colour in **Settings → Branding**.
5. Choose **New gallery**, drop the event folder, and send the client link on WhatsApp.

## Costs to expect

Chuno is free. You pay your hosts directly. Rough monthly costs for one studio, as of December 2026, in US dollars:

| Where it runs | Server and database | Photos on Cloudflare R2 | Total |
|---|---|---|---|
| Railway Hobby | $5 (includes $5 of usage; Chuno and Postgres usually stay within it) | $0–2 | **about $5–7** |
| DigitalOcean App Platform | $5 app (512 MB) + $7 dev database | $0–2 | **about $12–14** |
| Your own VPS | about $6 for 1 GB of memory (a DigitalOcean Droplet; similar elsewhere) | $0–2 | **about $6–8** |

- **Photos (R2):** the first 10 GB stored is free each month, then $0.015 per GB. Downloads (egress) are free, so families viewing photos costs nothing. A wedding takes about 0.6 GB, so 15 weddings fit in the free 10 GB and 100 GB costs about $1.35 a month. Uploads and views fall well within the free 1 million writes and 10 million reads a month.
- **Not included:** a domain name, if you want one (often $10–15 a year), and optional extras like DigitalOcean's own Droplet backups.
- Prices change. Check the official pages: [Railway](https://docs.railway.com/pricing/plans), [App Platform](https://docs.digitalocean.com/products/app-platform/details/pricing/), [Droplets](https://www.digitalocean.com/pricing/droplets), [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/).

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
