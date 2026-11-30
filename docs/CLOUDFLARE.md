# The API on Cloudflare (free plan)

My PA runs on Cloudflare Workers with a D1 (SQLite) database, 24/7, at <https://mypa-api.mohamed-tamer.workers.dev>: the Worker serves the website (the Expo web build in `mobile/dist`) and the API under `/api` from the same address. Keeping them on one origin matters: iPhone Safari and content blockers can block a page's requests to a different `*.workers.dev` site even when the address opens fine on its own. The old GitHub Pages address only forwards here. The same code also runs under Node for development and tests: `server/app.ts` is the whole API, `server/worker.ts` starts it on Cloudflare with D1, and `server/node.ts` / `server/index.ts` start it on a PC with `node:sqlite`. `wrangler.toml` holds the Worker's settings.

## Deploying

Website and server changes deploy together with:

```powershell
npm run deploy
```

It builds the website for this address, then uploads the Worker with it, reading `CLOUDFLARE_API_TOKEN` from `.env`. Settings that live in `.env` on the PC (OpenAI key and models, `ADMIN_TOKEN`) must also be set as Worker secrets; see below. To deploy automatically on every push to `main` instead, add the same token on GitHub under **Settings → Secrets and variables → Actions → New repository secret**, named `CLOUDFLARE_API_TOKEN`; the *Deploy API to Cloudflare* workflow then runs the tests, deploys, and checks the live API. Without that secret the workflow skips the deploy.

The token needs the **Edit Cloudflare Workers** template plus **Account → D1 → Edit**. The schema is created or upgraded by the API itself on start (`migrate()` in `server/db.ts`).

## Settings and secrets

| Name | Where | Purpose |
|---|---|---|
| `API_ORIGINS` | `wrangler.toml` | Websites allowed to call the API |
| `PASSWORD_ITERATIONS` | `wrangler.toml` | PBKDF2 rounds for new passwords (10,000 on the free plan) |
| `SUBSCRIBE_CONTACT` | `wrangler.toml` | Who people contact to subscribe, shown on Account |
| `OPENAI_API_KEY` | secret | Voice transcription and the assistant |
| `OPENAI_MODEL`, `OPENAI_TRANSCRIBE_MODEL` | secret | The chat and transcription models (copied from `.env`) |
| `ADMIN_TOKEN` | secret, and `.env` | Lets `npm run plan` change subscriptions |
| `PASSWORD_PEPPER` | secret, and `.env` | Key mixed into every password hash (see below) |
| `BREVO_API_KEY` | secret, and `.env` | Sends verification and password-reset emails ([EMAIL.md](EMAIL.md)); without it they are off |
| `EMAIL_FROM` | `wrangler.toml`, and `.env` | The sender address verified in Brevo |
| `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` | `wrangler.toml` | Web Push: identifies My PA to browsers' push services ([PUSH.md](PUSH.md)) |
| `VAPID_PRIVATE_KEY` | secret, and `.env` | Web Push signing key; changing it means every browser turns push on again |
| `BRIEFING_BATCH` | optional var | Morning briefings sent per 5-minute run (default 3, for the free plan's limits) |

**`PASSWORD_PEPPER` must never be lost or changed.** Passwords are stored as PBKDF2 of the password keyed with this secret, so a copy of the database (an export, a backup, a leaked token) is useless for guessing passwords without it; that is what makes the free plan's 10,000 rounds safe. Every password saved since it was set can only be checked with it: if it is deleted or replaced, nobody can sign in with a password until the admin sets new passwords for them (Admin panel). Keep the value from `.env` in a password manager as well. Passwords saved before it was set keep working and switch to keyed hashes at each person's next sign-in. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.

Change a secret with `npx wrangler secret put NAME` (with `CLOUDFLARE_API_TOKEN` set), then it applies immediately. Change a `wrangler.toml` value and run `npm run deploy`.

## Checking it

```powershell
node scripts/smoke-api.mjs https://mypa-api.mohamed-tamer.workers.dev
```

runs read-only checks (health, CORS for the website, sign-in providers, password checking, authentication). CI runs the full version against the Worker in Cloudflare's local runtime on every push. Live logs are in the Cloudflare dashboard under **Workers & Pages → mypa-api → Logs**.

## Free plan limits

- **100,000 requests a day.** Each open app syncs about every 30 seconds while in use, which is plenty for a personal user or small team.
- **About 10 ms of CPU per request.** This is why new passwords use 10,000 PBKDF2 rounds, keyed with `PASSWORD_PEPPER` so a leaked database cannot be cracked (old scrypt passwords still work and are upgraded at the next login), voice recordings are uploaded as the raw request body, and sync writes are single conditional statements. On the $5/month Workers plan, raise `PASSWORD_ITERATIONS` to 210000; passwords upgrade as people sign in.
- **D1: 5 GB of storage, 5 million rows read and 100,000 rows written a day.**
- **Rate limits** use the caller's address from `CF-Connecting-IP`, which Cloudflare sets and callers cannot fake. Signed-in people are counted per account, whether they sign in with a token (phones) or the cookie (website), at 180 requests a minute each, so people sharing one mobile-carrier address don't block each other; a made-up token counts as no sign-in. Every address also has a ceiling of 600 a minute. These counts are kept per Cloudflare location. Password guessing is limited per account in D1, so it holds everywhere: each sign-in attempt is counted before the password is checked, so after 10 attempts for one email within 15 minutes, more are refused until the 15 minutes are up, even when sent all at once (table `login_failures`; a correct password clears it). Someone who knows an email can therefore keep that account waiting by guessing. The admin setting a new password (or re-enabling the account) lifts the lock at once; Google/Apple sign-in also works if the account had linked it.

## Backups

D1 keeps 30 days of point-in-time history. To restore, use `npx wrangler d1 time-travel restore mypa --timestamp=<time>`. For a copy on your PC: `npx wrangler d1 export mypa --remote --output=backup.sql`.
