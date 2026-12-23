# Running your studio

Studio settings live in the app, not in environment variables. One install is one studio.

## Team and roles

The owner invites people from **Team**. An invite is a one-time link, good for 48 hours, that you copy or send on WhatsApp.

| Role | Can do |
|---|---|
| **Owner** | Everything: galleries, uploads, team, storage, backups, branding and update notices. There is one owner, made at first-run setup. |
| **Editor** | Make and edit galleries, share client links, see selections, upload photos. |
| **Uploader** | Upload photos to the studio's galleries. |

Team members who forget their password ask the owner. The owner sends them a one-time reset link from **Team**.

## Email notifications

**Settings → Account → Email notifications** has a switch for each kind of email. Each person sets their own; they're all on at first.

| Email | Who gets it |
|---|---|
| **A family sends their picks**: how many they picked, with a link to the gallery. | The owner and editors. |

Uploaders get none. The emails go to the address on each person's profile. Without email set up, the card says email is off.

### Setting up email

**Settings → Email** (owner only). Emails go out through [Resend](https://resend.com), an email service with a free plan (3,000 emails a month).

1. Sign up at Resend, open **Domains**, and add your studio's domain, like `marigoldstudio.in`. Add the DNS records it shows where your domain's DNS is, and wait until Resend says **Verified**.
2. In Resend, open **API Keys** and create a key with **Sending access**.
3. On **Settings → Email**, fill in **Send from** (like `Marigold Studio <photos@marigoldstudio.in>`, on that domain) and paste the key. **Save**, then **Send test email**: it goes to your own address.

The key is stored encrypted with `SECRET_KEY`, and the page only ever shows its last 4 characters. If `SECRET_KEY` changes, paste the key again. **Turn off email** removes it.

**Service address** is only for another service that answers Resend's API. If the server settings set email up ([Email](settings.md#email)), the page shows them instead and can't change them.

## Branding

**Settings → Branding** (owner only) sets the studio name, logo, theme colour, the WhatsApp number for "Message studio" buttons, and whether the dashboard uses the theme too. Every client link shows them.

- The logo (PNG or SVG, up to 1 MB) is kept in your bucket, so it needs [storage](storage.md). The browser uploads it straight to the bucket; on save, the server reads it back once to check it. SVGs with scripts, event handlers, embedded pages or outside links are refused.
- The app only shows the logo as an image, where an SVG can't run code. Its signed link makes the bucket send it as a download if someone opens it on its own.
- One colour builds the whole theme. Colours too light for white text (like pure yellow or white) are darkened just enough to stay readable.
- The client link address is your `BASE_URL`.

## Watermark

**Settings → Watermark** sets what clients see over every photo: your logo, text, or both; where it sits or repeated across the photo; its size, opacity and colour. Each gallery can turn it off.

- It is drawn on screen only. The files in your bucket are always clean.
- Changing it updates every gallery at once.
- Long-press save and right-click are blocked. It discourages copying. It can't stop someone with technical skills.

## Owner forgot the password

1. On the login page, choose **Owner? Recover with your setup code**.
2. Choose **Print a new setup code**. A new code appears in the server logs as a `WARN` line with `setup_code`. It works once, for 15 minutes. Asking again prints another code without cancelling earlier ones, so someone else pressing the button can't lock you out; use any code from the last 15 minutes. At most 20 codes wait at once.
3. Enter the code and a new password. Every device signed in as the owner is logged out, and every other waiting code stops working.

Where the logs are: Railway's **Deploy Logs**, App Platform's **Runtime Logs**, or `docker compose logs chuno` on a VPS.

The recovery link only shows when `SETUP_CODE_ENABLED` is `true`. If you set it to `false`, recover like this: set `SETUP_CODE_ENABLED=true`, restart, follow the steps above, then set it back to `false` and restart. Once an owner exists, turning it on only opens recovery; it never allows a second setup.
