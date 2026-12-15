# Storage

Photos live in your own private S3-compatible bucket. They never pass through the Chuno Photos server: the photographer's browser uploads straight to the bucket, and phones load straight from it, with signed links.

**Cloudflare R2 is recommended.** It has no download (egress) fees, and families view a lot of photos. Step-by-step R2 setup, with a key for that one bucket: [Deploy → Cloudflare R2](deploy.md#cloudflare-r2). Amazon S3 and other S3-compatible services work too.

## What the bucket needs

- **Private.** Chuno Photos refuses a bucket anyone can read, and there is no public-link option. Every photo gets its own signed link instead. On R2, leave **Public Development URL** off and don't connect a custom domain.
- **A key for this bucket only,** with read, write and delete on it. On R2 that's an Account API token with **Object Read & Write** on just this bucket.
- **The S3 API address** as the endpoint, with no bucket name or path after it. For R2: `https://<account-id>.r2.cloudflarestorage.com`. For Amazon S3: `https://s3.<region>.amazonaws.com`. Links are always signed on this address, not on a custom domain.
- **A CORS rule** for your Chuno Photos address. See [Bucket CORS](#bucket-cors).

## Connect it

Two ways. Pick one.

- **In the app (most people).** Leave the `S3_` settings empty. After setup, the owner opens **Settings → Storage**, picks Cloudflare R2, Amazon S3 or Other S3, and enters the endpoint, bucket, access key ID and secret. Keys entered in the app are encrypted with `SECRET_KEY`.
- **With settings.** Set `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` (all four, or none). Add `STORAGE_SETTINGS_EDITABLE=false` to stop anyone changing storage in the app. See [Settings](settings.md#storage).

Either way, Chuno Photos tests the bucket before using it: it writes, reads and deletes a small file under `STORAGE_PREFIX`, and checks that the bucket is not public. If the test fails, the message says why: wrong keys, no such bucket, can't reach the address, or a public bucket.

## Bucket CORS

Browsers upload straight to the bucket (the logo and photos), and families' phones read photos from it to build a zip when you allow downloads, so the bucket must allow requests from your Chuno Photos address. Set this CORS rule on the bucket, with your `BASE_URL` as the origin:

```json
[
  {
    "AllowedOrigins": ["https://photos.example.com"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

- **Cloudflare R2:** open the bucket, then **Settings → CORS Policy → Add CORS policy**, and paste the JSON.
- **Amazon S3:** open the bucket, then **Permissions → Cross-origin resource sharing (CORS) → Edit**, and paste the JSON.
- **MinIO** has no per-bucket CORS: set `MINIO_API_CORS_ALLOW_ORIGIN` to your `BASE_URL` instead. `docker-compose.yml` does this for local development.

Without the rule, uploads fail in the browser with a CORS error. If you change your address (say, to your own domain), update the rule too.

## What Chuno Photos keeps in the bucket

Everything goes under `STORAGE_PREFIX` (empty means the bucket root):

| Folder | What's in it |
|---|---|
| `galleries/` | Two resized copies of each photo: 400 px for the grid, 1600 px for swiping. A 3000 px copy too, only for galleries with **Full-quality view** on. No watermark is ever written into the files. |
| `branding/` | The studio logo. |
| `backups/` | The [nightly backups](backups.md). |

Original files never leave the photographer's computer. A 38 GB wedding uploads as about 0.6 GB.

## Changing storage

- A new connection only affects new galleries. Older galleries keep using the bucket they were made with, so their photos still load.
- Changed `SECRET_KEY`? Keys saved in the app can't be read any more. Enter them again in **Settings → Storage**.

## Limits

Set `MAX_STORAGE_GB` to cap how much photo storage the studio uses. Uploads that would go over it are refused. The dashboard shows what's used. See [Settings](settings.md#limits).
