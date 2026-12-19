# SPHERE demo requests

Cloudflare Worker and D1 database for the marketing-site demo form. The public API stays on a `workers.dev` hostname. Do not add a route, custom domain, or DNS record for the apex spheresce.com, and do not edit the `CNAME` file. The live Pages source is unchanged by this repo until someone switches it in the repository settings. See the site README for that one-time step.

The queue works with email turned off. `NOTIFY_EMAIL_ENABLED` defaults to `false` in code. Production sets it to `true`, so each new request also sends an alert to `NOTIFY_TO`.

## What it does

- `POST /api/demo-requests` validates the same rules as the page, rejects the honeypot, rate-limits by IP, and stores a row with status `pending`, `approved`, or `rejected`.
- `GET /admin` lists requests, filters by status, and marks a request approved, rejected, or pending again.
- Approving a request only changes that status. The Worker never emails the person who submitted the form and never sends a demo video or viewing link.
- Browser calls are limited to the origins in `ALLOWED_ORIGINS`, plus localhost while `ALLOW_LOCALHOST` is `true`.

The admin password and the notification recipient are Worker secrets. They are not in this repo and not in the marketing page.

Demo users are managed at `https://admin.spheresce.com/users`. Adding a user or resetting a password emails that person a one-time password and a link to `DEMO_LOGIN_URL` (`https://demo.spheresce.com/login.html` by default). The same password is still shown once on the admin page. If mail is unconfigured or the send fails, the user stays in D1 and the admin notice says to share the temporary password manually.

## Free tier

Workers and D1 both have a free tier that covers this queue. Rate limiting uses a D1 counter table, not the paid Workers rate-limiting binding. No paid add-on is required.

## Local checks

From this directory, on Node 22 or newer:

```bash
npm test
```

The marketing page can be previewed from the repository root:

```bash
python3 -m http.server 8765
```

Open `http://127.0.0.1:8765/#demo-request-form`. The form validates in the browser. It will not deliver anywhere until `config.js` points at a deployed Worker.

For a local Worker:

```bash
npx wrangler d1 migrations apply sphere-demo-requests --local
```

Copy `.dev.vars.example` to `.dev.vars`, set `ADMIN_PASSWORD` and `RATE_LIMIT_SALT`, and leave `COOKIE_SECURE=false` so the admin cookie works on `http://localhost`. The example also sets `ALLOW_LOCALHOST=true`, which is the only place localhost is allowed. Production `wrangler.toml` sets `ALLOW_LOCALHOST` to `false`. `.dev.vars` is gitignored.

```bash
npx wrangler dev
```

The local API is `http://127.0.0.1:8787/api/demo-requests`. Point a local copy of `config.js` at that URL only for the preview, and do not commit that change. Sign in at `http://127.0.0.1:8787/admin`.

## Deploy

1. Install Wrangler (3 or 4) and log in:

   ```bash
   npx wrangler login
   ```

2. From this directory, create the D1 database:

   ```bash
   npx wrangler d1 create sphere-demo-requests
   ```

3. Copy the printed database id into `wrangler.toml`, replacing `<d1-database-id>`. Leave `account_id` unset unless your Wrangler login needs it, and do not commit a real account id if you can avoid it. Do not put secrets in `wrangler.toml`.

4. Apply the migration:

   ```bash
   npx wrangler d1 migrations apply sphere-demo-requests --remote
   ```

   That applies `migrations/0001_init.sql`, `migrations/0002_approval_email.sql`, `migrations/0003_video_link.sql`, and `migrations/0004_consent_nullable.sql`.

5. Set secrets. Wrangler prompts for the value so it is not stored in the shell history as an argument if you paste it at the prompt:

   ```bash
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put RATE_LIMIT_SALT
   ```

   Use a long random admin password. `NOTIFY_TO` is a plain var in `wrangler.toml` and names the internal inbox that gets new-request alerts.

6. Deploy:

   ```bash
   npx wrangler deploy
   ```

   Wrangler prints a `workers.dev` URL. The public API stays on that hostname. A host route in `wrangler.toml` is attached only when someone deploys.

7. The deployed API is `https://sphere-demo-requests.aged-bonus-5453.workers.dev/api/demo-requests`. `config.js` is already set to that URL. It is the only place the page reads the endpoint. Do not put an inbox address in any file under the site root.

8. Sign in at `https://admin.spheresce.com` after that hostname is attached, or on the Worker’s `/admin` path. The workers.dev `/admin` path remains a fallback and can be dropped later. The password is the `ADMIN_PASSWORD` secret.

## Admin host

`admin.spheresce.com` is served by this same Worker. Requests are chosen by hostname, the same way as `video.spheresce.com`. On that host, `GET /` is the sign-in page or the queue, so the address is `https://admin.spheresce.com`. `/admin` on that host still opens the same page. The admin host does not serve `/api` or the video player.

The session cookie set on `admin.spheresce.com` includes `Domain=admin.spheresce.com`. It is not sent to `video.spheresce.com`, the marketing site, or workers.dev. Sign-in on workers.dev still sets a host-only cookie for that host. Sign-in stays rate-limited, and the queue forms still use the CSRF token.

`wrangler.toml` has `custom_domain = true` for `admin.spheresce.com`, declared the same way as `video.spheresce.com`. Deploy is what attaches the hostname on the Cloudflare zone. This repo does not change DNS, secrets, or Cloudflare Access.

A wildcard Cloudflare Access application on spheresce.com may already cover `admin.spheresce.com`, the same way it covers `video.spheresce.com`. Whether to change Access is a separate decision.

The workers.dev `/admin` path stays as a fallback. It can be dropped later once `https://admin.spheresce.com` is the address everyone uses.

Sign-in compares the submitted password with the `ADMIN_PASSWORD` secret. The Worker does not enforce a minimum length. Set or replace that secret with `npx wrangler secret put ADMIN_PASSWORD`. Do not put the value in the repo.

## Video host

`video.spheresce.com` is served by this same Worker. Requests are chosen by hostname. The public API stays on the workers.dev host. `/admin` remains there as a fallback. The video host does not serve `/admin` or `/api`.

Each approval email contains a personal link, `https://video.spheresce.com/v/<token>`. The token is an HMAC of the request id and an expiry. `VIDEO_LINK_TTL_DAYS` defaults to 7, and the email states the UTC date of that expiry. A link that was already issued keeps the expiry it was signed with. The current expiry is stored on the request. Rejecting the request, or sending a new link, stops the previous link. The player reads `SPHERE_Executive_Overview.mp4` from R2 and converts `SPHERE_Executive_Overview.srt` to WebVTT when the captions are requested. A `.vtt` object is not stored. The player does not offer a download control. The `/video` response uses `Content-Disposition: inline`. A browser that opens that URL directly is sent back to the player page. Playback and range requests are unchanged.

Before `npx wrangler deploy` for this host:

```bash
npx wrangler r2 bucket create sphere-video-overview
npx wrangler r2 object put sphere-video-overview/SPHERE_Executive_Overview.mp4 --file ./SPHERE_Executive_Overview.mp4 --content-type video/mp4
npx wrangler r2 object put sphere-video-overview/SPHERE_Executive_Overview.srt --file ./SPHERE_Executive_Overview.srt --content-type text/plain
npx wrangler secret put VIDEO_LINK_SECRET
npx wrangler d1 migrations apply sphere-demo-requests --remote
```

`wrangler.toml` has `custom_domain = true` for `video.spheresce.com`. Deploy attaches that hostname on the Cloudflare zone. `APPROVAL_EMAIL_ENABLED` is `true`. Turn it off only if `https://video.spheresce.com` stops resolving or Email Sending is no longer onboarded.

`ALLOWED_ORIGINS` in `wrangler.toml` lists `https://www.spheresce.com` and `https://spheresce.com`. `https://admin.spheresce.com` is not an intake origin. The admin queue uses same-origin form posts, and the public request form does not call the API from that host. `ALLOW_LOCALHOST` is `false` there, so localhost is not accepted in production. Append another origin to that variable at deploy time if a preview host must call the API, and do not commit an organization hostname. `.dev.vars` is what turns localhost on for `wrangler dev`.

Optional rate-limit vars, if the defaults (8 demo posts per IP per hour, 8 admin sign-in attempts per IP per 15 minutes) are too tight:

- `DEMO_RATE_LIMIT`
- `DEMO_RATE_WINDOW_MS`
- `ADMIN_LOGIN_RATE_LIMIT`
- `ADMIN_LOGIN_WINDOW_MS`

## Approval email

When an admin marks a request approved, the Worker can email that person the demo video link. `APPROVAL_EMAIL_ENABLED` is `true` in `wrangler.toml`, matching production. Set it to `false` to stop approval mail. The queue works with the flag off.

The message is sent with the `SEND_EMAIL` binding. Recipients are not restricted. `allowed_sender_addresses` is only `no-reply@spheresce.com`, so the from address cannot drift. Sending to arbitrary recipients requires the Workers Paid plan. The Workers Free plan can send only to verified destination addresses.

`EMAIL_FROM` is `Logic Pursuits <no-reply@spheresce.com>`. `VIDEO_URL` is `https://video.spheresce.com`. The message greets the person by name, gives a personal overview link, states the UTC expiry date, and says someone from Logic Pursuits will be in touch to schedule a live demo. It signs off as Logic Pursuits and does not set a response address.

Onboard spheresce.com before turning the flag on:

1. The zone must use Cloudflare DNS. In the dashboard, open Compute > Email Service > Email Sending and choose Onboard Domain for spheresce.com.
2. Apply the `cf-bounce` records Cloudflare shows. Leave the apex MX and SPF records alone. The new records are:
   - MX records on `cf-bounce.spheresce.com` so bounces route to Cloudflare.
   - TXT on `cf-bounce.spheresce.com`: `v=spf1 include:_spf.mx.cloudflare.net ~all`
   - TXT on `cf-bounce._domainkey.spheresce.com` for the DKIM key Cloudflare generates.
3. Add DMARC on `_dmarc.spheresce.com`. Onboarding may add `v=DMARC1; p=reject` when no DMARC record exists. If anything else might send as `@spheresce.com`, start with `p=none`, confirm the new mail authenticates, then tighten the policy. Use the exact records from the dashboard.

Approving a request claims the row when it has not been sent and there is no claim from the last 3 minutes, sends once, then sets `approval_email_sent_at`. A failed send stores `approval_email_error` and clears the claim. A claim older than 3 minutes is recorded as failed, including a claim for a new link, so the queue does not stay on “Sending.” Rejecting a request or marking it pending clears the stored link expiry, so the old token cannot work again. Approving that request again does not send mail and does not restore the old expiry. Use **Send new link** after a successful first send. That action is hidden while a send is in progress. If issuing a new link fails, the error stays visible even though an earlier message was sent.

Admin notification mail is separate. See the next section.

## Demo user mail

Adding a demo user on `/users` sends an invite to that address. Resetting a password sends a new one-time password. Both messages use the same `SEND_EMAIL` binding and `EMAIL_FROM` as approval mail, from `no-reply@spheresce.com`. They include the username, the temporary password, and `DEMO_LOGIN_URL`. The default login URL is `https://demo.spheresce.com/login.html`. The message signs off as the SPHERE team.

The admin page still shows the one-time password after add or reset. The notice says whether the email was sent. A missing binding, a thrown send, or any other send failure leaves the D1 row in place and asks the admin to share the temporary password manually. The Worker does not return 500 for that mail failure. Temporary passwords are not written to logs.

## Email

New requests always appear in D1 and on `/admin`. Production also sends an alert to the internal inbox in `NOTIFY_TO` (`info@amisoftsolutions.net`). The alert goes through the same `SEND_EMAIL` binding as approval mail, from `Logic Pursuits <no-reply@spheresce.com>`, so it needs no extra DNS. `EMAIL_PROVIDER` must be `cloudflare_email` for the alert to send. With `off` the Worker skips it.

`NOTIFY_EMAIL_ENABLED` must be the string `true` or the Worker will not send mail. The recipient is the `NOTIFY_TO` var, an internal inbox, and never the work email on the request. If `NOTIFY_TO` is the same address as the requester, the send is skipped.

The admin-notification options below do not add DNS on spheresce.com. Approval mail, above, needed the `cf-bounce` records.

### 1. Admin queue only

No mailbox and no DNS. Set `NOTIFY_EMAIL_ENABLED` to `false`. Review `/admin` and reply yourself from your own mail if you want to.

### 2. Cloudflare `send_email` binding (production)

This is what production uses.

- The `send_email` binding is already present for approval mail. Do not add a destination allowlist to it.
- Var `EMAIL_PROVIDER` is `cloudflare_email`.
- `EMAIL_FROM` is Logic Pursuits at no-reply@spheresce.com, and `allowed_sender_addresses` allows only that sender.
- Var `NOTIFY_TO` is `info@amisoftsolutions.net`. On the Workers Free plan the recipient must be a verified destination address. On Workers Paid any recipient works.
- Var `NOTIFY_EMAIL_ENABLED` is `true`.

Sending as an address at spheresce.com would require Email Routing DNS on spheresce.com. Do not do that for this project.

### 3. A free transactional provider and an already-verified sender

Resend is wired up. The free tier is enough for a low volume of admin alerts.

- Verify a sender domain you already control. That DNS lives on the sender domain, not on spheresce.com. A provider that has already verified the sender does not need a new spheresce.com record.
- Set var `EMAIL_PROVIDER` to `resend`.
- Set var `EMAIL_FROM` to that verified sender.
- Set secret `RESEND_API_KEY` and var `NOTIFY_TO`.
- Set var `NOTIFY_EMAIL_ENABLED` to `true` and redeploy.

Other providers (for example Brevo or Postmark) are the same shape: an API key plus a sender that is already verified. Only Resend is implemented. Add another provider in `src/email.js` if you need one, and keep `NOTIFY_EMAIL_ENABLED` false until it is configured.

### What not to add for admin alerts

Do not turn on admin alerts by adding these:

- Cloudflare Email Routing on spheresce.com
- MailChannels records on spheresce.com
- A Worker route or custom domain that points the apex spheresce.com at this Worker. `video.spheresce.com` and `admin.spheresce.com` are the host routes already in `wrangler.toml`.

Approval mail uses Email Sending on spheresce.com, which is the `cf-bounce` records and DMARC described above. That is separate from admin alerts.

## Files

| Path | Purpose |
| --- | --- |
| `src/index.js` | Public `POST /api/demo-requests`, plus hostname routing for the video and admin hosts |
| `../shared/demo-request-validate.js` | Shared validation. The marketing page imports this file. Do not put secrets or an endpoint in it. |
| `src/admin.js` | Admin queue, including `admin.spheresce.com` |
| `src/email.js` | Admin alerts, approval mail, and demo user invite or reset mail |
| `src/demo-users.js` | Demo user admin page, including invite and password-reset mail |
| `migrations/0001_init.sql` | D1 schema |
| `migrations/0002_approval_email.sql` | Approval email columns |
| `migrations/0003_video_link.sql` | Current video-link expiry |
| `migrations/0004_consent_nullable.sql` | Lets a missing consent answer be NULL |
| `src/video.js` | Player, video stream, and captions on the video host |
| `wrangler.toml` | Bindings and placeholders |

## Request body

JSON fields are `requestType` (`Demo request`), `fullName`, `jobTitle`, `organization`, `workEmail`, `phone`, `faxNumber` (honeypot, must be empty), and `formLoadedAt` (millisecond timestamp from when the form was shown).

`country`, `organization_type`, `interest`, and `heard_about` stay in D1. New rows leave those text columns at the existing blank default. `consent_to_contact` also stays. A new request that does not send it stores NULL, written explicitly in the insert. `migrations/0004_consent_nullable.sql` allows that NULL and copies existing 0 and 1 values unchanged. The admin queue and the notification omit a null consent answer. A stored 1 still reads as Yes, and a stored 0 still reads as No.
