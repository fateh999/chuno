# Deploy Chuno Photos

Chuno Photos is one Docker image (`ghcr.io/fateh999/chuno`) plus Postgres and a private S3-compatible bucket for photos. Pick one way to run it:

| Path | Good for | Database | HTTPS |
|---|---|---|---|
| [Railway](#railway) | The fewest steps. The Hobby plan is enough for one studio. | Railway Postgres | Included |
| [DigitalOcean App Platform](#digitalocean-app-platform) | A managed app on DigitalOcean | Dev database (no backups of its own, see below) | Included |
| [Your own server (VPS)](#your-own-server-vps) | Any server with Docker, including a DigitalOcean Droplet | Postgres in Docker | Caddy, automatic |

Monthly costs for each are in the README, [Costs to expect](../README.md#costs-to-expect). Every path runs the same image. Database updates (migrations) run automatically each time Chuno Photos starts. Background jobs run inside the same app: there is no separate worker and no Redis.

Then, on every path:

1. [Set up the bucket](#1-set-up-the-bucket) (before or after deploying).
2. Deploy.
3. [Create the owner account](#first-run-the-setup-code) with the setup code from the logs.

## 1. Set up the bucket

Photos go straight from browsers to your bucket and never through the Chuno Photos server. Cloudflare R2 is recommended because it has no download fees. Any S3-compatible bucket works.

### Cloudflare R2

1. In the Cloudflare dashboard, open **R2 object storage** and choose **Create bucket**. Give it a name, like `chuno-photos`.
2. Keep the bucket private. Leave **Public Development URL** off and don't connect a custom domain. Chuno Photos refuses a bucket anyone can read; it gives every photo its own signed link instead.
3. Make a key that can reach only this bucket. On the R2 **Overview** page, next to **API Tokens**, choose **Manage**, then **Create Account API token**:
   - **Permissions:** Object Read & Write.
   - **Specify bucket(s):** Apply to specific buckets only, and pick the bucket from step 1.
   - Choose **Create Account API token**.
4. Copy these from the confirmation page. The secret is shown only once.

   | Chuno Photos setting | Where it comes from |
   |---|---|
   | `S3_ENDPOINT` | The S3 endpoint, `https://<account-id>.r2.cloudflarestorage.com`, with no bucket name after it |
   | `S3_BUCKET` | The bucket name from step 1 |
   | `S3_ACCESS_KEY_ID` | Access Key ID |
   | `S3_SECRET_ACCESS_KEY` | Secret Access Key |

5. Add the CORS rule from [Bucket CORS](storage.md#bucket-cors), with your Chuno Photos address as the origin. Browsers upload with it; without it uploads fail. On Railway and App Platform you get the address after deploying, so add the rule then.

You can give Chuno Photos the four values as settings while deploying, or leave them empty and enter them later in **Settings → Storage**. Keys entered in the app are encrypted with `SECRET_KEY`.

## Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/Xe6bBA?utm_medium=integration&utm_source=button&utm_campaign=chuno)

1. Choose **Deploy on Railway** and sign in. The template adds two services: **Chuno Photos** (the image) and **Postgres**.
2. Fill in the S3 settings from [step 1](#1-set-up-the-bucket), or leave them empty and connect storage in the app. Everything else is filled in for you, including a random `SECRET_KEY`.
3. Choose **Deploy**. When Chuno Photos is running, open its public address (on the Chuno Photos service, under **Settings → Networking**).
4. [Create the owner account](#first-run-the-setup-code). The setup code is in the Chuno Photos service's **Deploy Logs**.

To use your own domain, add it under **Settings → Networking → Custom Domain** (target port 8080), then set `BASE_URL` to `https://` plus that domain and update the bucket's CORS rule to match.

## DigitalOcean App Platform

[![Deploy to DigitalOcean](https://www.deploytodo.com/do-btn-blue.svg)](https://cloud.digitalocean.com/apps/new?repo=https://github.com/fateh999/chuno/tree/main)

The button reads [`.do/deploy.template.yaml`](../.do/deploy.template.yaml): the Chuno Photos service from the image, a dev Postgres database, and a job that updates the database before each deploy.

1. Choose **Deploy to DigitalOcean** and sign in.
2. Under the environment variables, set `SECRET_KEY` to a random value of at least 32 characters. Make one with `openssl rand -hex 32`. Keep it: if it changes, keys saved in the app must be entered again.
3. Fill in the S3 settings from [step 1](#1-set-up-the-bucket), or leave them empty and connect storage in the app.
4. Pick a region and choose **Create App**. `BASE_URL` and `DATABASE_URL` are set for you.
5. [Create the owner account](#first-run-the-setup-code). The setup code is in the app's **Runtime Logs**.

> [!IMPORTANT]
> **The dev database is not backed up by DigitalOcean.** Chuno Photos' [nightly backups](backups.md) cover it: every night Chuno Photos saves your data to the bucket's `backups/` folder and keeps the last 14. Keep `BACKUPS_ENABLED` on (it is by default) and connect a bucket. If the database is lost, start a fresh install and restore from a backup on the Setup screen. To have DigitalOcean back it up as well, upgrade the dev database to a managed database in the app's settings.

To use your own domain, add it in the app's **Settings → Domains**. `BASE_URL` follows the app's primary domain. Update the bucket's CORS rule to match.

## Your own server (VPS)

Any Linux server with Docker and the Compose plugin works, including a DigitalOcean Droplet. 1 GB of memory is enough. The files are in [`deploy/vps`](../deploy/vps): Chuno Photos, Postgres and [Caddy](https://caddyserver.com), which gets and renews the HTTPS certificate by itself. Postgres is never reachable from outside the server.

1. Point your domain (like `photos.yourstudio.com`) at the server with an A (or AAAA) DNS record, and open ports 80 and 443 in the firewall.
2. On the server, get the files:

   ```bash
   mkdir chuno && cd chuno
   base=https://raw.githubusercontent.com/fateh999/chuno/main/deploy/vps
   curl -fsSL -O "$base/docker-compose.yml" -O "$base/Caddyfile"
   curl -fsSL "$base/.env.example" -o .env
   ```

3. Fill in `.env`: `DOMAIN`, `POSTGRES_PASSWORD` (`openssl rand -hex 24`), `SECRET_KEY` (`openssl rand -hex 32`) and, if you have them, the S3 settings from [step 1](#1-set-up-the-bucket). Any other setting from [`.env.example`](../.env.example) can go there too.
4. Start it:

   ```bash
   docker compose up -d
   docker compose logs chuno   # the setup code is here
   ```

5. Open `https://` plus your domain and [create the owner account](#first-run-the-setup-code).

Check that it's healthy with `curl https://photos.yourstudio.com/healthz`. It answers `{"ok":true,...}` when Chuno Photos and its database are up.

### Already have Postgres and HTTPS?

Run the image on its own. It listens on port 8080; put your HTTPS proxy in front of it.

```bash
docker run -d --name chuno --restart unless-stopped -p 8080:8080 \
  -e BASE_URL=https://photos.yourstudio.com \
  -e DATABASE_URL=postgres://user:pass@host:5432/chuno \
  -e SECRET_KEY=<the output of: openssl rand -hex 32> \
  -e TRUSTED_PROXY=true \
  ghcr.io/fateh999/chuno:latest
```

Keep the same `SECRET_KEY` every time you start it. Every setting is in [Settings](settings.md).

## First run: the setup code

The first time Chuno Photos starts with an empty database, it prints a one-time setup code in its logs, as a `WARN` line like this:

```json
{"level":"WARN","msg":"no owner yet: open https://photos.yourstudio.com/setup and enter this setup code","setup_code":"ABCD-EFGH-JKLM"}
```

The logs are in Railway's **Deploy Logs** for the Chuno Photos service, App Platform's **Runtime Logs**, or `docker compose logs chuno` on a VPS.

Open your Chuno Photos address. It shows the Setup screen. Enter the code, your studio name, your email and a password. This account becomes the owner. Then connect your bucket in **Settings → Storage** if you didn't set the S3 settings.

- Moving from another install, or starting over after losing the database? Choose **Restore from a backup** on the Setup screen instead of creating an owner. See [Restore on a fresh install](backups.md#restore-on-a-fresh-install).
- Forgot the owner password later? See [Owner forgot the password](studio.md#owner-forgot-the-password).

## How to update

Pull the new image and restart; database updates run by themselves. The steps for each host are in [Updating](updating.md#how-to-update).

## If something goes wrong

- **Chuno Photos stops right after starting.** A setting is missing or wrong. The last log line names it, like `SECRET_KEY is required`.
- **Uploads fail with a CORS error in the browser.** The bucket's CORS rule doesn't list your Chuno Photos address. See [Bucket CORS](storage.md#bucket-cors).
- **No setup code in the logs.** An owner already exists, or `SETUP_CODE_ENABLED` is `false`.

---

## For maintainers

### Before the buttons work

- **A release.** Tag a version (like `v1.0.0`); the release workflow pushes `ghcr.io/fateh999/chuno:v1.0.0` and `:latest`.
- **A public image.** On GitHub, open the `chuno` package (Your profile → Packages → chuno → Package settings) and set its visibility to **Public**. Railway, App Platform and `docker compose pull` pull it without credentials.
- **A public repository.** The DigitalOcean button reads `.do/deploy.template.yaml` from the repository, and the VPS steps download files from it.
- **The Railway template**, published as below, with its code in the Railway button links (this file and the README).

### Publishing the Railway template

The template is published at [railway.com/deploy/chuno](https://railway.com/deploy/chuno): its code is `Xe6bBA`, and the buttons above use it. Edit it in Railway under **Workspace settings → Templates**. These steps rebuild it from scratch if it's ever lost.

Railway templates are made in Railway's dashboard, not from a file in the repository. Do this once, signed in to the Railway account that should own the template:

1. Open **Workspace settings → Templates** and choose **New Template**. The template composer opens.
2. Add the database: **Add New → Database → PostgreSQL**. Keep its name, `Postgres`.
3. Add Chuno Photos: **Add New → Docker Image**, image `ghcr.io/fateh999/chuno:latest`. Name the service `Chuno Photos`.
4. On the Chuno Photos service, **Variables** tab, add these. Give each the description shown; the person deploying sees it.

   | Variable | Value | Description |
   |---|---|---|
   | `BASE_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` | Public address of Chuno Photos. Change it if you add your own domain. |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Postgres connection, over Railway's private network. |
   | `SECRET_KEY` | `${{secret(64, "abcdef0123456789")}}` | Encrypts stored keys and signs sessions. Generated for you; keep it. |
   | `TRUSTED_PROXY` | `true` | Chuno Photos runs behind Railway's proxy. |
   | `PORT` | `8080` | The port Chuno Photos listens on. Railway's health check uses it. |
   | `S3_ENDPOINT` | (empty) | Optional. Bucket S3 address, like `https://<account-id>.r2.cloudflarestorage.com`. Leave the four S3 values empty to connect storage in the app. |
   | `S3_BUCKET` | (empty) | Optional. Bucket name. |
   | `S3_ACCESS_KEY_ID` | (empty) | Optional. Access key for that bucket only. |
   | `S3_SECRET_ACCESS_KEY` | (empty) | Optional. Secret for that key. |

   Every other setting keeps its default (see `.env.example`).

5. On the Chuno Photos service, **Settings** tab:
   - **Networking → Public Networking:** enable HTTP, target port `8080`.
   - **Deploy → Healthcheck Path:** `/healthz`.
   - **Deploy → Restart Policy:** On Failure.
   - Leave the start command empty. The image starts `chuno serve`, which updates the database first, so no pre-deploy command is needed.
6. Choose **Create Template**. Railway opens the Templates page.
7. Copy the template's link, `https://railway.com/new/template/<code>`, and put that code in the Railway buttons in this file and in the README. The link works as it is; publishing is only needed to list Chuno Photos in Railway's marketplace.
8. Optional: choose **Publish** next to the template. Name: `Chuno Photos`. Description (75 characters at most): "Photo selection for wedding photographers: families swipe to pick photos". Category: Other. The overview needs Railway's sections: "Deploy and Host Chuno Photos with Railway", "About Hosting Chuno Photos", "Common Use Cases", "Dependencies for Chuno Photos Hosting" and "Why Deploy Chuno Photos on Railway?".
9. Test it: deploy the template into a new project, open the address and check that the Setup screen shows and the setup code is in the **Deploy Logs**. Then delete the test project.

> [!NOTE]
> You can also turn a working project into a template (**Generate Template** in the project's settings, or `railway templates create`). Railway then keeps only values that reference something or are generated, and drops plain ones: on Chuno Photos, `PORT` and `TRUSTED_PROXY`; on Postgres, `POSTGRES_USER`, `POSTGRES_DB`, `PGPORT`, `PGDATA`, `SSL_CERT_DAYS` and `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`. Put them back in the template editor and mark the four S3 values optional before using it. Without the Postgres values, Chuno Photos can't log in to the database.
