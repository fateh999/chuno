# Backups and restore

Chuno Photos backs up its own database to your bucket. You don't need a separate database backup, even on a host that doesn't back up Postgres.

## What a backup holds

- **In it:** galleries, client picks and selections, the team, studio settings, branding, watermark and storage connections. Passwords stay hashed and storage keys stay encrypted.
- **Not in it:** the photos. They are already in your bucket, and a restore never touches them.

A backup is one gzip-compressed JSON file, like `backups/chuno-backup-20261211T020000.000Z.json.gz`, under `STORAGE_PREFIX` in your bucket.

## Nightly backups

- Every night at 2 AM, server time, Chuno Photos saves a backup and keeps the last 14. Older ones are deleted. Set `TZ` to change the time zone (see [Settings](settings.md#network-and-database)).
- The owner sees them in **Settings → Storage → Backups**: when the last one ran, its size, and any error. A failed backup is tried again.
- **Back up now** saves one right away. **Download latest** saves the newest file to your computer.
- **Back up every night** turns the nightly job off and on.
- Backups need a connected bucket. `BACKUPS_ENABLED=false` hides the card and stops the job for the whole install.

Backups live in the same bucket as the photos. To keep a copy somewhere else, use **Download latest** now and then, or copy the `backups/` folder with your storage provider's tools.

## Restore on a running install

Use this to undo a mistake, like a deleted gallery. Owner only.

1. Open **Settings → Storage**. In the Backups card, choose **Restore…**.
2. Pick a backup. The list shows the backups in the bucket, newest first.
3. Choose **Restore**, type `RESTORE` and confirm.

What happens:

- Chuno Photos first saves a backup of right now, so you can undo the restore. If it can't, nothing is restored.
- Everything goes back to the backup time in one step. Anything changed since then is lost, including client picks.
- Everyone is logged out, on every device. Log in again with the email and password you had at the backup time.
- If something goes wrong, nothing is changed.

## Restore on a fresh install

Use this to move to a new server, or to start again after losing the database.

1. Deploy Chuno Photos as usual, with a new, empty database. Use the same `STORAGE_PREFIX` as before (empty if you never set one).
2. Open your Chuno Photos address. On the Setup screen, choose **Moving or recovering? Restore from a backup**.
3. Enter the setup code from the server logs.
4. Enter the bucket where the backups are: endpoint, bucket, access key ID and secret. If the install has `S3_` settings, they are used and the form doesn't ask.
5. Choose **Find backups**. Chuno Photos shows the newest backup and what it holds. Choose **Restore latest backup**, or **Pick another backup** first.
6. Log in with the owner's old email and password.

The restored galleries load their photos from the same bucket. If the new install has a different `SECRET_KEY`, the keys you just typed are saved for that bucket. Connections to any other bucket must be entered again in **Settings → Storage**.

Restore only works while the install has no users. Once an owner exists, use [Restore on a running install](#restore-on-a-running-install).

## If a restore is refused

- **"This backup was made by a newer version of Chuno Photos."** Update this server to that version or newer, then restore. See [Updating](updating.md).
- **"This file isn't a backup this server can restore."** The file is damaged or wasn't made by Chuno Photos. Pick another backup.
- **"Couldn't list backups in this bucket."** Check the endpoint, bucket and keys, and that `STORAGE_PREFIX` matches the old install.
