# Chuno v1 build checklist

Self-hosted photo selection for wedding photographers. Go + Postgres + S3-compatible storage, React frontend, one Docker image. AGPL.

**Design:** https://claude.ai/artifact/UXtyJD81z81nrAHf3WzwZd

**How we work:** one checkbox = one issue = one PR. Every PR is a vertical slice: backend, screen and tests together, and ends with something you can try (each issue has a **Demo** line). Full details for each issue are in GitHub issues.

---

## M0 · Foundation

- [x] **#1 App skeleton and settings.** Go app, `chuno.Run(Options)`, env settings, `/healthz`, CI.
- [x] **#2 Database and migrations.** pgx, goose, sqlc, per-request schema, first tables. _(after #1)_
- [x] **#3 Frontend shell and design system.** Vite + React in the binary, design tokens, base components, `/api/config`. _(after #1)_
- [x] **#4 Docker, local dev and releases.** Docker image, compose with Postgres + MinIO, `make dev`, release workflow. _(after #1, #2, #3)_

## M1 · Accounts and team

- [x] **#5 First-run setup and login.** Setup code, owner account, sessions, login, empty dashboard. _(after #2, #3)_
- [x] **#6 Account settings and owner recovery.** Account page, devices, owner recovery. _(after #5)_
- [x] **#7 Team invites and roles.** Roles, invite links, WhatsApp share, join flow. _(after #5)_
- [x] **#8 Password reset links for team members.** Owner-sent reset links for members. _(after #7)_

## M2 · Storage

- [x] **#9 Storage connection.** Bucket settings, connection test, signed links. _(after #6)_

## M3 · Galleries and upload

- [x] **#10 Create galleries and the galleries list.** Gallery model, New gallery form, dashboard list. _(after #9)_
- [x] **#11 Upload photos from a folder.** Folder scan, browser resize, direct upload, progress. _(after #10)_
- [x] **#12 Reliable uploads: pause, resume and retry.** Pause, resume after tab close, retry, add more photos. _(after #11)_
- [x] **#13 Gallery page and the client link.** Gallery page, share link, expiry from first share, seed data. _(after #11)_
- [x] **#14 Gallery settings and background jobs.** Job queue, gallery settings, close and delete. _(after #13)_

## M4 · Branding and watermark

- [x] **#15 Branding.** Logo, colour theme, WhatsApp number, live preview. _(after #9)_
- [x] **#16 Watermark editor and WatermarkedPhoto.** Watermark settings, `WatermarkedPhoto` component. _(after #15)_

## M5 · Client selection

- [x] **#17 Client link: welcome, PIN and expiry.** Branded welcome, PIN, expired, welcome back, device IDs. _(after #13, #16)_
- [x] **#18 Swipe to pick.** Swipe card, Keep/Maybe/Skip, undo, preload, picks API. _(after #17)_
- [x] **#19 Offline picks and family picking together.** IndexedDB queue, sync status, shared selection, album limit. _(after #18)_
- [x] **#20 Review picks and full-screen view.** Review grid, filters, full screen, HD view. _(after #19)_
- [x] **#21 Submit the selection.** Confirm, submit, lock, done screen, New badge, reopen. _(after #20)_

## M6 · After selection

- [x] **#22 Export for album design.** CSV export, AI instructions. _(after #21)_
- [x] **#117 Copy picks to a folder.** Chrome/Edge one-click copy of picked originals. _(after #22)_
- [ ] **#23 Preview as client.** Read-only client preview. _(after #18)_
- [ ] **#24 Selection progress for the photographer.** Picked, Maybe, seen %, latest picks, last activity. _(after #19)_
- [x] **#25 Downloads.** Single and zip downloads, only when allowed. _(after #21)_

## M7 · Running a studio server

- [x] **#26 Nightly backups.** JSON backups to the bucket, keep 14. _(after #14)_
- [x] **#27 Restore.** In-app restore, restore on fresh install. _(after #26)_
- [x] **#28 Update notice.** Daily release check, owner banner, how-to. _(after #14)_
- [x] **#29 Automatic photo cleanup.** Retention job. _(after #14, #21)_

## M8 · Launch

- [x] **#30 One-click deploy.** Railway, DigitalOcean and VPS deploy. _(after #4)_
- [x] **#31 README and docs.** README, docs, contributing. _(after #30)_

---

## Cost rules

- Photos never pass through the server; no server-side image work.
- One service: app + jobs in one binary, Postgres as the queue.
- Store 2 clean sizes per photo by default (grid + swipe); full quality is opt-in. Watermarks are drawn on screen, never stored.
- Delete photos as soon as the retention rules allow.

Not in v1 (parked): support/diagnostics page, passkeys, photo notes, laptop client layout, Hindi client UI, reminders, gallery search, email.
