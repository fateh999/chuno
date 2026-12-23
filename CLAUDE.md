# Chuno

## In one line
Photographers upload a wedding. Families get one WhatsApp link. They swipe to pick album photos.

## The basics
- One install = one studio.
- Self-hosted and open source (AGPL).
- Keep the start-up options below, even though they look simple now.

## Tech
- **Backend:** Go. One binary. Commands: `serve`, `migrate`, `version`.
- **Go libraries:** chi (routes), pgx + sqlc (database), goose (migrations).
- **Database:** Postgres.
- **Photos:** S3-compatible bucket. Cloudflare R2 is the default.
- **Frontend:** React + Vite + TypeScript in `web/`. Built into the Go binary.
- **Docker:** small image (distroless), on GHCR.
- **Deploy:** Railway (Hobby plan is enough), DigitalOcean, or any VPS.
- **Outside contributors** must sign a CLA before we merge their code.

## Rules (already decided, don't change)

### Database
- One studio per schema.
- Studio settings = one row in `studio_settings`.
- Never add a `studio_id` column.
- Never write a schema name in SQL or migrations.

### Settings
- Every install-wide setting comes from an environment variable. No config files.
- Validate them at start-up. A bad or missing value stops the app with a one-line message.
- Keep `.env.example` up to date, with a comment per variable.

| Variable | Default | What it does |
|---|---|---|
| `BASE_URL` | — (required) | Public address of the install |
| `DATABASE_URL` | — (required) | Postgres connection |
| `DB_SCHEMA` | `public` | Schema to use |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | — | Photo storage (can also be set in the app) |
| `STORAGE_PREFIX` | empty | Folder inside the bucket |
| `STORAGE_SETTINGS_EDITABLE` | `true` | Show storage settings in the app |
| `UPDATE_CHECK` | `true` | Check for new versions daily |
| `BACKUPS_ENABLED` | `true` | Nightly backups to the bucket |
| `SETUP_CODE_ENABLED` | `true` | First-run owner setup with a code |
| `MAX_ACTIVE_GALLERIES` | empty (no limit) | Limit on open galleries |
| `MAX_STORAGE_GB` | empty (no limit) | Limit on stored photos |
| `MAX_LINK_EXPIRY_DAYS` | empty (365) | Limit on how long a link works |
| `TRUSTED_PROXY` | `false` | Trust `X-Forwarded-*` headers |
| `SITE_NOTICE` | empty | Banner text shown on every page |
| `RESEND_API_KEY`, `EMAIL_FROM` | empty (email off) | Email notifications through Resend |
| `RESEND_BASE_URL` | `https://api.resend.com` | Another service with Resend's API |
| `EMAIL_SETTINGS_EDITABLE` | `true` | Show email service settings in the app |
| `SECRET_KEY` | — (required) | Encrypts stored keys and signs sessions |

- The frontend learns which features are on from `GET /api/config` and hides the rest.

### Start-up options
- One entry point: `chuno.Run(chuno.Options{})`.
- Optional hooks. Leave them empty for normal use:
  - `StudioResolver` → which schema a request uses. Default: `DB_SCHEMA`.
  - `Limits` → limits for a request. Default: the env limits.
  - `ExtraRoutes` → add more HTTP routes. Default: none.
  - `Middleware` → wrap every request (e.g. to block some actions). Default: none.
- Every feature must work with no hooks set.

### Photos
- Photos never go through our server.
- Browser uploads straight to the bucket. Phones load straight from the bucket.
- Use signed links. Sign them on the bucket's S3 address, not a custom domain.
- Keep links the same for a few hours, so phones can cache.
- The bucket is always private. No public URL option.

### Photo sizes
- The photographer's browser resizes photos. The server never does.
- Always make: 400 px (grid) and 1600 px (swipe).
- Make 3000 px only if the gallery has "Full-quality view" on. It's off by default.
- Files are always clean. No watermark inside the files.

### Watermark
- The watermark is drawn on screen only.
- Every client photo uses one component: `WatermarkedPhoto`.
- It draws the photo on a canvas or as a background. Never a plain `<img>`.
- It blocks long-press save and right-click.
- Changing the watermark updates all galleries at once.
- UI must be honest: "It discourages copying. It can't stop someone with technical skills."

### Downloads
- Only when the gallery allows it.
- Give the sharpest clean size we have (3000 px, else 1600 px).

### Migrations and releases
- Migrations only add. New columns or tables are fine.
- Remove old columns only in a later release, once no code uses them.
- Old and new versions must both work during an update.
- Versions: `v1.3.1` = fix, `v1.4.0` = features, `v2.0.0` = breaking (release notes say what to do).
- Migrations run automatically when the app starts.

### Server
- One service only.
- Background jobs run inside the binary, using Postgres as the queue.
- No Redis. No separate worker.

### Deleting photos
- 7 days after the family submits, or
- 14 days after the link expires.
- Whichever comes first. Keep selections and the CSV.

### Clients
- One link per gallery.
- All phones on the link share one selection.
- The album limit counts picks from all phones.
- Picks save on the phone first, then sync. Bad internet never loses picks.

### Other
- Login: email + password. The owner is created on first run, using a setup code from the server logs. No passkeys.
- Export: a CSV + copyable AI instructions. No scripts.
- In Chrome and Edge, "Copy picks to a folder" copies the picked originals in the browser. Copy only: never move, rename, delete or overwrite the photographer's files.
- Never add face recognition or AI training on photos.
- Don't name hosting companies in the UI unless needed.

## Design
- Full design: https://claude.ai/artifact/UXtyJD81z81nrAHf3WzwZd
- Each issue links the screens to build.
- Match the layout, text and look.
- If something in the design won't work, say so in the PR. Don't guess.
- If the design and these rules disagree, the rules win.

## How we work
- `ROADMAP.md` is the checklist.
- One checkbox = one issue = one PR.
- Every PR is a vertical slice: backend, screen and tests together.
- Every PR ends with something you can try. Follow the issue's **Demo** line and say in the PR how you checked it.
- PRs that change a screen show it at 1280 px and 390 px, next to the design. Put the images on the `pr-screenshots` branch in a folder per issue (e.g. `14-settings/`) and link them in the PR body.
- Keep PRs reviewable: if one grows past ~800 changed lines (excluding generated code), stop and ask to split it.
- Branch: `<issue-number>-short-name`
- PR title and commits follow [Conventional Commits](https://www.conventionalcommits.org): `<type>(<scope>): <summary>`, e.g. `feat(db): add Postgres connection and migrations`. release-please reads them to pick the next version and write release notes.
  - Types: `feat` (new feature → minor), `fix` (bug fix → patch), `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`.
  - Breaking change: add `!` (`feat!: …`) and a `BREAKING CHANGE:` footer saying what to do.
  - Scopes (optional): `db`, `api`, `web`, `auth`, `storage`, `jobs`, `docker`, `ci`.
  - Don't put the issue number in the title; GitHub adds the PR number when squashing.
- PRs are squash-merged, so the PR title becomes the commit on `main`.
- PR body: `Closes #n`, the screens built, how to test.
- One issue per PR. No refactors mixed in.
- Tests: unit tests for logic, a real-Postgres test for queries and migrations.
- Tick the box in `ROADMAP.md` in the PR that finishes it.
- Run `make lint test` before every PR.

## Commands
- `make run` · `make test` · `make lint` · `make build`
- `docker compose up -d` → Postgres + MinIO for local dev
- `make dev` → migrations, then Go + Vite with live reload (open `localhost:5173`)
- `make seed` → a demo gallery with sample photos
