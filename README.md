# Chuno Photos

[![Views](https://komarev.com/ghpvc/?username=fateh999-chuno&label=views&color=9c2b5c&style=flat)](https://github.com/fateh999/chuno)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/fateh999)

**Families swipe. You get the album picks.**

Chuno Photos is a photo selection tool for wedding photographers. You upload a wedding, send the family one WhatsApp link, and everyone picks their favourite photos on their own phones. You get back one shared list of picks to start the album.

Self-hosted, open source (AGPL), one Docker image. One install = one studio.

**[Try the demo →](https://fateh999.github.io/chuno/)** It runs in your browser with a sample studio: swipe as the family, then see the picks as the photographer. Nothing is saved; reload to start over.

<p>
  <img src="docs/images/client-welcome-390.webp" alt="The family opens the link: the studio's logo, the couple's names and Start selecting" width="32%">
  <img src="docs/images/client-swipe-390.webp" alt="Swiping on a phone: skip, Maybe or keep, with the album limit at the top" width="32%">
  <img src="docs/images/client-review-390.webp" alt="Review your picks: a grid of the family's picks, then Submit selection" width="32%">
</p>
<p>
  <img src="docs/images/dashboard-1280.webp" alt="The photographer's dashboard: galleries with their status and picks so far" width="49%">
  <img src="docs/images/gallery-1280.webp" alt="A gallery page: photos by function, the family's selection so far, and the client link with Send on WhatsApp" width="49%">
</p>

<sub>Demo photos from <a href="https://www.pexels.com">Pexels</a>. See <a href="#photo-credits">photo credits</a>.</sub>

## What it does

**For the photographer**
- Drop an event folder. Subfolders become functions (Haldi, Mehendi, Wedding, Reception…).
- Photos are resized in your browser before upload. A 38 GB wedding uploads as about 0.6 GB.
- Uploads pause, resume after closing the tab, and retry on bad internet.
- Send the client link on WhatsApp. Add a PIN if you like. Links expire, and you can extend them.
- Your logo, colours and WhatsApp number on every client link.
- An on-screen watermark over every photo. The files stay clean.
- See how far each family has got: picked, in Maybe, how much they've seen, their latest picks and last activity. A **New** badge when they submit.
- Reopen a selection if the family wants changes.
- Preview a gallery as the family sees it. Your swipes aren't saved.
- Let the family download clean photos, their picks or all of them, if you allow it. Their phone zips them itself.
- Export the picks as a CSV, with instructions to paste into an AI assistant so it writes the commands that copy the picked originals into a new folder.
- Copy the picked originals into a new folder in one click (Chrome and Edge on a computer). Your original folder is never changed.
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

## How it works

```
Photographer's browser ──resize──► your bucket (R2 / S3)
                                       ▲
Family's phone ─────signed links───────┘
        │
        └──picks──► Chuno Photos server (Go) ──► Postgres
```

- Photos never pass through the Chuno Photos server. Browsers upload to and load from your bucket using signed links.
- The bucket stays private.
- Two sizes are stored per photo: 400 px (grid) and 1600 px (swipe). 3000 px is optional per gallery.
- Your original files never leave your computer.

## Privacy

- Originals stay on your computer. Only resized copies are uploaded.
- Every gallery has its own private, unguessable link, with an optional PIN.
- No face recognition. No AI training on photos. Ever.
- Photos are deleted from your bucket automatically, 7 days after the family submits or 14 days after the link expires, whichever comes first. Picks are kept.

## Deploy

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/Xe6bBA?utm_medium=integration&utm_source=button&utm_campaign=chuno)
[![Deploy to DigitalOcean](https://www.deploytodo.com/do-btn-blue.svg)](https://cloud.digitalocean.com/apps/new?repo=https://github.com/fateh999/chuno/tree/main)

You need three things: somewhere to run the Docker image, a Postgres database, and an S3-compatible bucket for photos. Cloudflare R2 is recommended for the bucket, because it has no download fees. Railway and App Platform give you a web address; on your own server you need a domain.

| Path | Good for | You get |
|---|---|---|
| **Railway** | The fewest steps | Chuno Photos and Postgres, HTTPS included |
| **DigitalOcean App Platform** | A managed app on DigitalOcean | Chuno Photos and a dev database, HTTPS included |
| **Your own server (VPS)** | Any server with Docker | Chuno Photos, Postgres and Caddy for HTTPS, from [`deploy/vps`](deploy/vps) |

**[docs/deploy.md](docs/deploy.md) has the full steps**, including the R2 bucket with a key for that bucket only. To try Chuno Photos on your own computer first, follow the [local setup](CONTRIBUTING.md#local-setup): `make seed` adds a demo gallery.

After deploying:

1. Open your Chuno Photos address. It shows the Setup screen.
2. Enter the setup code from the server logs ([where to find it](docs/deploy.md#first-run-the-setup-code)), then your studio name, email and a password. This is the owner account.
3. Connect your bucket in **Settings → Storage**, if you didn't set the `S3_` settings.
4. Add your logo and colour in **Settings → Branding**.
5. Choose **New gallery**, drop the event folder, and send the client link on WhatsApp.

## Costs to expect

Chuno Photos is free. You pay your hosts directly. Rough monthly costs for one studio, as of December 2026, in US dollars:

| Where it runs | Server and database | Photos on Cloudflare R2 | Total |
|---|---|---|---|
| Railway Hobby | $5 (includes $5 of usage; Chuno Photos and Postgres usually stay within it) | $0–2 | **about $5–7** |
| DigitalOcean App Platform | $5 app (512 MB) + $7 dev database | $0–2 | **about $12–14** |
| Your own VPS | about $6 for 1 GB of memory (a DigitalOcean Droplet; similar elsewhere) | $0–2 | **about $6–8** |

- **Photos (R2):** the first 10 GB stored is free each month, then $0.0185 per GB (Cloudflare's price for accounts opened from January 2027; older accounts pay $0.015 until mid-March 2027). Downloads (egress) are free, so families viewing photos costs nothing. A wedding takes about 0.6 GB, so 15 weddings fit in the free 10 GB and 100 GB costs about $1.67 a month. Uploads and views fall well within the free 1 million writes and 10 million reads a month.
- **Not included:** a domain name, if you want one (often $10–15 a year), and optional extras like DigitalOcean's own Droplet backups.
- Prices change. Check the official pages: [Railway](https://docs.railway.com/pricing/plans), [App Platform](https://docs.digitalocean.com/products/app-platform/details/pricing/), [Droplets](https://www.digitalocean.com/pricing/droplets), [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/).

## Need help setting it up?

- **Free:** ask in [GitHub Discussions](https://github.com/fateh999/chuno/discussions).
- **Paid setup:** we set Chuno Photos up for you, on your own server account. We connect your bucket and your domain (for example `photos.yourstudio.com`), check that backups run, and finish with a short handover call. One-time fee, and you own everything. To ask for it, send a DM to [@fateh9009 on X](https://x.com/fateh9009).

Setup help covers the install only. After that, updates and running the server are up to you.

## Docs

- [Deploy](docs/deploy.md): Railway, DigitalOcean or your own server, and the R2 bucket.
- [Storage](docs/storage.md): what the bucket needs, CORS, and changing storage.
- [Settings](docs/settings.md): every environment variable.
- [Backups and restore](docs/backups.md): nightly backups, undoing a mistake, moving servers.
- [Updating](docs/updating.md): new versions, and how to update on each host.
- [Running your studio](docs/studio.md): team roles, branding, watermark, and owner password recovery.

## Support Chuno Photos

Chuno Photos is free and open source. If it saves your studio time, you can [buy me a coffee](https://buymeacoffee.com/fateh999).

<a href="https://buymeacoffee.com/fateh999"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy me a coffee" height="50"></a>

---

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the local setup (Go, Node and Docker; `make dev` runs it all), the checks, how we work, and the [CLA](CLA.md) that outside contributors agree to before we merge.

**Tech:** Go (chi, pgx, sqlc, goose) · Postgres · React + Vite + TypeScript, built into the Go binary · distroless Docker image on GHCR.

## Photo credits

The wedding photos in the screenshots at the top are free photos from [Pexels](https://www.pexels.com), used under the [Pexels license](https://www.pexels.com/license/). Thank you to the photographers:

- [Photo 4128977](https://www.pexels.com/photo/4128977/) by Rani Sahu
- [Photo 7153785](https://www.pexels.com/photo/7153785/) by Keyur Mali
- [Photo 8242700](https://www.pexels.com/photo/8242700/) by Krishna Videotech
- [Photo 10454182](https://www.pexels.com/photo/10454182/) by Subhasish Baidya
- [Photo 19613670](https://www.pexels.com/photo/19613670/) by Supriyo Raii
- [Photo 25489380](https://www.pexels.com/photo/25489380/) by Rahul Pandit
- [Photo 27960941](https://www.pexels.com/photo/27960941/) by Kewal Nagda
- [Photo 33417236](https://www.pexels.com/photo/33417236/) by The Visionary Vows
- [Photo 35069916](https://www.pexels.com/photo/35069916/) by Ankush Chaure
- [Photo 35457633](https://www.pexels.com/photo/35457633/) by Aalap Creation
- [Photo 38922738](https://www.pexels.com/photo/38922738/) by STAR FILM PRODUCTION

## License

[AGPL-3.0](LICENSE)
