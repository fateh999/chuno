# Settings

Every install-wide setting is an environment variable. There are no config files.

- Chuno Photos checks every setting when it starts. A bad or missing value stops it with a one-line message that names the setting, like `SECRET_KEY is required`.
- [`.env.example`](../.env.example) has the same list, with a comment on each. Copy it to `.env` for local development.
- Studio settings (name, logo, colours, watermark, team) are not here. They are set in the app and kept in the database.

How you set them depends on the host: Railway's **Variables** tab, App Platform's environment variables, or the `.env` file next to `docker-compose.yml` on a VPS. See [Deploy](deploy.md).

## Required

| Variable | Default | What it does |
|---|---|---|
| `BASE_URL` | none | Public address of the install, like `https://photos.yourstudio.com`. `http` or `https`, with no path. Client links are made from it. |
| `DATABASE_URL` | none | Postgres connection: a `postgres://` address, or `key=value` settings. |
| `SECRET_KEY` | none | Encrypts storage keys saved in the app and signs sessions. At least 32 characters: make one with `openssl rand -hex 32`. Keep it. If it changes, everyone signs in again and storage keys saved in the app must be entered again. |

## Storage

Photo storage in a private S3-compatible bucket. Set all four `S3_` values, or none and connect storage in the app instead. Setup steps: [Storage](storage.md).

| Variable | Default | What it does |
|---|---|---|
| `S3_ENDPOINT` | empty | The bucket's S3 API address, with no bucket or path after it. For Cloudflare R2: `https://<account-id>.r2.cloudflarestorage.com`. |
| `S3_BUCKET` | empty | The bucket name. |
| `S3_ACCESS_KEY_ID` | empty | Access key for that bucket only. |
| `S3_SECRET_ACCESS_KEY` | empty | The key's secret. |
| `STORAGE_PREFIX` | empty | A folder inside the bucket for all Chuno Photos files. Empty means the bucket root. Useful when the bucket holds other things too. |
| `STORAGE_SETTINGS_EDITABLE` | `true` | Show storage settings in the app. Set `false` to fix storage to the `S3_` values, so nobody can change it in the app. The Storage page then shows only the space used, the limit and backups. |

## Features

| Variable | Default | What it does |
|---|---|---|
| `UPDATE_CHECK` | `true` | Ask GitHub once a day for the newest Chuno Photos release, and show the owner a banner when one is out. It sends only the app name and version, nothing about your studio. See [Updating](updating.md). |
| `BACKUPS_ENABLED` | `true` | Save a backup of the data to the bucket every night at 2 AM server time, and keep the last 14. `false` hides the Backups card and stops the nightly job. See [Backups and restore](backups.md). |
| `SETUP_CODE_ENABLED` | `true` | Allow first-run owner setup, and owner password recovery, with a one-time code from the logs. See [Owner forgot the password](studio.md#owner-forgot-the-password). |
| `SITE_NOTICE` | empty | A banner shown at the top of every page, like `Demo install, data resets nightly`. Empty means no banner. |

## Email

Email notifications, like "a family sent their picks". The owner can set up email in the app, on **Settings → Email**; these settings are for setting it on the server instead, and win when set. Without either, email is off and everything else works the same. Each person turns each kind on or off in **Settings → Account**; see [Email notifications](studio.md#email-notifications).

| Variable | Default | What it does |
|---|---|---|
| `RESEND_API_KEY` | empty | An API key from [Resend](https://resend.com). Turns email on. Add and verify your sending domain in Resend first. |
| `EMAIL_FROM` | empty | Who the emails come from, like `Marigold Studio <photos@example.com>`. Its domain must be verified with the email service. Required with `RESEND_API_KEY`. |
| `RESEND_BASE_URL` | `https://api.resend.com` | Another service that answers the same API as Resend (`POST /emails`), to use it instead. |
| `EMAIL_SETTINGS_EDITABLE` | `true` | Let the owner set up email on **Settings → Email**. Set `false` so only the settings above can turn email on; the Email page then just shows them. |

## Limits

Empty means no limit. Each must be a whole number above 0.

| Variable | Default | What it does |
|---|---|---|
| `MAX_ACTIVE_GALLERIES` | empty | Most galleries open at once. Making one more asks you to close one first. |
| `MAX_STORAGE_GB` | empty | Most photo storage, in GB. Uploads that would go over it are refused. |
| `MAX_LINK_EXPIRY_DAYS` | empty | Most days a client link can be set to work, up to 365 (which is also the limit when empty). **+7 days** can extend a link again and again, but never further than this from today. |

## Network and database

| Variable | Default | What it does |
|---|---|---|
| `TRUSTED_PROXY` | `false` | Trust `X-Forwarded-*` headers for the visitor's address. Set `true` only behind a proxy you control: Railway, App Platform and the VPS setup set it for you. When `true`, a `CF-IPCity` header from the proxy also shows each signed-in device's city on the Account page. |
| `DB_SCHEMA` | `public` | Postgres schema to use. Lowercase letters, digits and `_`, up to 63. Change it only to keep Chuno Photos apart from other tables in the same database. |

Chuno Photos always listens on port 8080 inside its container.

The nightly backup runs at 2 AM in the server's time zone. Set the standard `TZ` variable, like `TZ=Asia/Kolkata`, to change it. Without `TZ`, containers use UTC.

## Development and tests only

These are not app settings. Leave them out on a real install.

| Variable | Default | What it does |
|---|---|---|
| `DEV_RELEASES_API` | GitHub's API | Where the update check asks for the newest release. Point it at a fake server to try the "new version" banner. It must answer `GET /repos/fateh999/chuno/releases/latest` like GitHub does. |
| `TEST_DATABASE_URL` | empty | A throwaway Postgres for `make test`. The database tests are skipped when it is empty. They create and drop schemas. |
| `TEST_S3_ENDPOINT` | empty | A private bucket for the storage tests, which are skipped when it is empty. They write under `chuno-test/`. |
| `TEST_S3_BUCKET` | empty | The test bucket's name. |
| `TEST_S3_ACCESS_KEY_ID` | empty | Access key for the test bucket. |
| `TEST_S3_SECRET_ACCESS_KEY` | empty | The test key's secret. |

---

This page and `.env.example` list the same variables. `make test` fails if they drift apart (`docs_test.go`).
