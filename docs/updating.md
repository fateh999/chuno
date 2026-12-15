# Updating

Updating means running the new Docker image. Database updates (migrations) run automatically when the new version starts. Galleries, picks and settings stay as they are.

## When there's a new version

- Once a day, Chuno Photos asks GitHub for the newest release. It sends only the app name and version.
- When a newer one is out, the owner sees a banner on the dashboard. **What's new** opens the release notes. **How to update** shows the steps below.
- Closing the banner hides it until the next version.
- `UPDATE_CHECK=false` turns the check off. Then watch the [releases page](https://github.com/fateh999/chuno/releases) yourself.

Read the release notes first. A major version (like 2.0.0) says what to do before you update.

## How to update

- **Railway:** open your Chuno Photos service, then **Settings**. Under **Source**, press the update button, or redeploy the service.
- **DigitalOcean App Platform:** open your app, then **Settings**. Edit the **Source**, pick the new tag (like `v1.4.0`) and save. If the source is `latest`, redeploy instead to get the newest version. On a Droplet, follow the VPS steps.
- **VPS:** in the folder with your `docker-compose.yml`, run:

  ```bash
  docker compose pull && docker compose up -d
  ```

  If the file pins a version, change the image to the new tag (like `ghcr.io/fateh999/chuno:v1.4.0`) first.

The in-app **How to update** dialog shows these same steps. If you change one, change the other (`web/src/components/UpdateNotice.tsx`).

## Version numbers

| Example | What changed | What to do |
|---|---|---|
| `v1.3.1` | Fixes | Update any time. |
| `v1.4.0` | New features | Update any time. |
| `v2.0.0` | A breaking change | Read the release notes first. They say what to do. |

## Why updates are safe

- Migrations only add: new tables and columns. Old columns are removed only in a later release, once no code uses them.
- So the old and new versions both work on the same database during an update, and a host can start the new version before stopping the old one.
- Take a backup before a major version: **Settings → Storage → Back up now**. See [Backups and restore](backups.md).
