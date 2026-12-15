# Contributing to Chuno Photos

Thanks for helping. This page covers the CLA, the local setup, and how we work.

Before you start, read [CLAUDE.md](CLAUDE.md). It holds the rules that are already decided (one schema per studio, photos never through the server, migrations only add, and so on). If something you want to build breaks one of them, open an issue first.

## What to work on

- [ROADMAP.md](ROADMAP.md) is the checklist. One checkbox = one issue = one pull request.
- Each issue says what to build, links the screens in the [design](https://claude.ai/artifact/UXtyJD81z81nrAHf3WzwZd), and has a **Demo** line: what someone can try when it's done.
- For a bug or an idea that isn't on the roadmap, open an issue before writing code.

## The CLA

Outside contributors agree to the [Contributor License Agreement](CLA.md) before we merge their code. It gives the maintainer, and everyone who gets Chuno Photos from the maintainer, a license to use, change, sublicense and distribute your contribution, and a patent license for it. You keep the copyright to your work.

To agree, post this comment on your first pull request, from the account that opened it:

```
I have read the Chuno Photos CLA in CLA.md and I agree to it.
```

You only do this once. Contributing for your employer? Make sure they allow it (section 4 of the CLA), or ask in an issue about a company agreement first.

## Local setup

**You need:** Go (the version in `go.mod`), Node (the version in `web/.nvmrc`), Docker, and [golangci-lint](https://golangci-lint.run) v2 for `make lint`.

```bash
cp .env.example .env   # then set the local values below
docker compose up -d   # Postgres + MinIO, with the bucket chuno-dev
make dev               # migrations, then Go (air) + Vite with live reload
make seed              # a demo gallery with sample photos
```

Open `http://localhost:5173`. Vite serves the app there and passes `/api` to Go on `:8080`. Ctrl-C stops both. The first time, the Setup screen asks for the setup code: it's in the `make dev` output.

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

| Command | What it does |
|---|---|
| `make dev` | Migrations, then Go and Vite with live reload |
| `make seed` | A demo gallery with sample photos |
| `make run` | Just the Go server, on `:8080` |
| `make test` | Go tests (with `-race`) and web tests |
| `make lint` | `go vet`, golangci-lint, TypeScript and ESLint |
| `make build` | The web app, then one binary in `bin/chuno` |
| `make sqlc` | Regenerate the database code after changing `migrations/` or `queries/` |
| `make demo` | The browser-only demo, in `web/dist-demo` |
| `make demo-serve` | The demo at `http://localhost:4173/chuno/` |

To build the image yourself: `docker build -t chuno .`

## Demo

The public demo is the real web app running entirely in the browser, with nothing saved: every page load starts from the same sample studio, and a reload starts over. It needs no Go, Postgres or bucket.

- The code is in `web/src/demo/`. It answers the app's `/api` requests in memory, with the same JSON as the Go handlers, and keeps uploads as `blob:` links. Features the demo can't have (backups, storage settings, the update check) are turned off through `GET /api/config`, as an install would. The screens have no demo code.
- Sample photos and their credits are in `web/demo-public/`: Pexels photos, resized to 400 and 1600 px by `web/scripts/demo-photos.mjs`.
- `make demo` builds it with `vite build --mode demo`, for `/chuno/` (set `DEMO_BASE` for another path). `npm run build` and the binary don't include it.
- `.github/workflows/demo.yml` publishes it to GitHub Pages on every push to `main`, once Pages is on (Settings → Pages → Source: GitHub Actions).

Changed an API response? Change the demo's handler to match: `web/src/demo/server.test.ts` and `app.test.tsx` run the demo's API against the real screens.

## Releases

[release-please](https://github.com/googleapis/release-please) keeps a release PR open on `main`. It holds the next version, picked from the pull request titles since the last release (`fix` → patch, `feat` → minor, `!` → major), and the new `CHANGELOG.md` entries.

1. Close and reopen the release PR so its checks run. release-please opens it with GitHub's built-in token, which doesn't start other workflows.
2. Merge it. release-please tags the version (like `v1.4.0`) and creates the GitHub Release, then `.github/workflows/release.yml` builds `ghcr.io/<owner>/chuno` for that tag and `latest`.

A `v*` tag pushed by hand still runs `release.yml` on its own.

Tags hold the source only. The image builds the web UI itself, but a Go program that imports Chuno Photos (to use `chuno.Run` with its hooks) needs it built first: check out the tag, run `make web`, and point your `go.mod` at that checkout with a `replace` directive. Without it, the API works but every page shows a "web app not built" notice.

**Tech:** Go (chi, pgx, sqlc, goose) · Postgres · React + Vite + TypeScript, built into the Go binary · distroless Docker image on GHCR.

## Tests

- Run `make lint test` before every pull request. CI runs the same checks.
- Unit tests for logic. A real-Postgres test for queries and migrations: they run when `TEST_DATABASE_URL` is set and are skipped otherwise. Storage tests need the `TEST_S3_` values.
- `make test` also checks the docs: every link in the Markdown files must reach a file and heading that exist, and [docs/settings.md](docs/settings.md) must list the same variables as `.env.example`. Adding a setting? Add it to both, and to `internal/config`.

## Pull requests

- **One issue per pull request.** No refactors mixed in.
- **A vertical slice:** backend, screen and tests together, ending with something you can try. Follow the issue's **Demo** line and say in the pull request how you checked it.
- **Keep it reviewable.** If it grows past about 800 changed lines (not counting generated code), stop and ask to split it.
- **Branch:** `<issue-number>-short-name`, like `31-docs`.
- **Title and commits** follow [Conventional Commits](https://www.conventionalcommits.org): `<type>(<scope>): <summary>`, like `feat(db): add Postgres connection and migrations`. Pull requests are squash-merged, so the title becomes the commit on `main`, and release-please reads it to pick the next version and write the release notes.
  - Types: `feat` (new feature), `fix` (bug fix), `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`.
  - Scopes (optional): `db`, `api`, `web`, `auth`, `storage`, `jobs`, `docker`, `ci`.
  - A breaking change adds `!` (`feat!: …`) and a `BREAKING CHANGE:` footer saying what to do.
  - Don't put the issue number in the title.
- **Body:** `Closes #n`, the screens you built, and how to test.
- **Screenshots:** if it changes a screen, add screenshots at 390 px (phone) and 1280 px (desktop) wide, including any error or empty states the issue mentions.
- **Design:** match the layout, text and look of the linked screens. If something in the design won't work, say so in the pull request instead of guessing. If the design and [CLAUDE.md](CLAUDE.md) disagree, CLAUDE.md wins.
- **Roadmap:** tick the issue's box in [ROADMAP.md](ROADMAP.md) in the pull request that finishes it.

## License

Chuno Photos is licensed under [AGPL-3.0](LICENSE).
