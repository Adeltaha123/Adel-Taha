# Architecture

## One app, three targets

`mobile/` is an Expo SDK 58 (React Native) app with its own package lock. The same code runs in Expo Go, native builds, and the browser (react-native-web). Where a device API differs, a `name.web.ts` file replaces `name.ts` in the web build; for example `platform/secure.ts` uses the iOS Keychain / Android Keystore while `secure.web.ts` uses browser storage, and `platform/phone-auth.ts` uses expo-local-authentication while `phone-auth.web.ts` uses WebAuthn.

Node.js + TypeScript + Hono supplies one API; SQLite (Cloudflare D1 in production, `node:sqlite` on a PC) stores accounts, sessions, workspaces, invitations, and records. `shared/` holds code both sides use: data types (`domain.ts`), API contracts (`api.ts`), record merging (`sync.ts`), the command parser (`commands.ts`), check-in planning (`checkins.ts`), dashboard calculations (`productivity.ts`), and assistant contracts (`assistant.ts`). Metro resolves the `.js` import suffixes in these NodeNext sources to TypeScript.

## Code boundaries

Keep screens in `mobile/src/features`, the shell and UI kit in `mobile/src/app`, local persistence and sync in `mobile/src/data/store.ts`, and device APIs in `mobile/src/platform`. On the server, `app.ts` defines routes, `records.ts` validates records, `db.ts` is the one database interface (D1 or node:sqlite) and the schema, `http.ts` errors, sessions and rate limits, `passwords.ts` password hashing, `plans.ts` plans and the AI allowance, `assistant.ts` the AI routes, `admin.ts` the super admin panel, and `oauth.ts` social sign-in.

## App lock

`platform/lock.ts` keeps a 4-digit PIN as a salted hash (`pin-hash.ts`: SHA-256 in the phone's Keychain/Keystore; `pin-hash.web.ts`: 300,000-round PBKDF2 in browser storage) and offers phone unlock: Face ID, fingerprint, or the phone's own PIN/passcode on phones, and a WebAuthn platform credential in browsers. Phone unlock is saved only after one successful prompt. The app relocks after three minutes in the background; in the browser a reload within three minutes of use stays unlocked for that tab, unless Lock now was used or wrong PINs are making the keypad wait. From the fifth wrong PIN the keypad waits 30 seconds, doubling with each further wrong PIN up to 15 minutes; the count survives restarts. The lock gates the interface and does not encrypt AsyncStorage.

## Authentication and synchronization

The Assistant uses authenticated routes in `server/assistant.ts`. The server calls OpenAI Responses with a strict output schema and transcription with bounded audio uploads. The app applies approved proposals through its scoped local store. Provider keys never enter the app bundle. See ASSISTANT.md.

Signing in selects the personal workspace and restores cached account scopes. Edits queue a debounced sync; offline records are retained. Conversation records store bounded text history per user within the current workspace; team membership also grants access to them. `shared/checkins.ts` plans local task check-ins and the notification adapter schedules them.

Passwords use PBKDF2-SHA256 with a per-hash iteration count (10,000 on Cloudflare's free plan, 210,000 under Node), keyed with the server secret `PASSWORD_PEPPER` when it is set; older hashes still verify and are upgraded at the next login. Random sessions and invitation codes are stored as hashes. Sessions last 30 days and renew (at most daily) while used: phones send a bearer token, the website an HttpOnly cookie. Invitations last seven days and are single use. Membership checks isolate workspaces. Requests are rate limited per signed-in person and per address, and wrong passwords lock that account for 15 minutes after 10 attempts.

Mutations carry expected record versions. Stale edits return conflicts instead of overwriting data. Tombstones preserve deletions; identical retries are idempotent. Device records are imported into a workspace only when the user chooses to.

The API (Hono) runs on Cloudflare Workers with D1 in production and on Node with `node:sqlite` in development and tests, through one async `Db` interface in `server/db.ts`. D1 has no interactive transactions, so related writes go through atomic batches and sync writes only apply if the stored version is unchanged. See CLOUDFLARE.md.

## Website

The Cloudflare Worker serves the Expo web build and the API from one address (see DEPLOYMENT.md); the old GitHub Pages address only forwards there with the device's offline items. `mobile/public/sw.js` is an empty service worker that caches nothing, so the site is never served stale. Open tabs of the website follow each other's saved changes, and signing out or in as someone else in one tab restarts the others.

## Current limits

Password recovery uses one-time recovery codes; email verification and emailed reset links need an email service (docs/EMAIL.md). People delete their own accounts from Account (server/account.ts). On the website, every tab merges what another tab saved into its own data per item before saving, under a Web Lock (mobile/src/data/merge-saved.ts, mobile/src/platform/saved-store.web.ts). Audio does not sync. Microphone, notifications, and Face ID need validation on physical devices.

Run `npm run check`, `npm run expo:check`, and `npm run test:expo` after substantial changes. See [deployment](DEPLOYMENT.md) and [phone setup](EXPO.md).
