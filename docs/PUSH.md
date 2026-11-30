# Push notifications

The API sends push notifications to the people a change concerns, never to whoever made it:

| Event | Who is told |
|---|---|
| A team task is assigned to someone | The person it is assigned to |
| A task someone assigned to another person is completed | The person who created it |
| Someone joins a team with an invitation | The team's owner and admins |
| The morning briefing is due (their time, in their time zone) | Everyone with push on and the briefing on |
| Someone comments on a team task | The task's assignee and whoever created it |
| Sunday at the briefing time: the weekly review | Everyone with push on and the weekly review on |

The morning briefing by push is written by the assistant from that day's tasks, one AI request a day from the person's allowance; when the AI is unavailable or the free allowance is used up, the fixed summary is sent instead (`shared/briefing.ts`). A Cron Trigger (every 5 minutes, `wrangler.toml`) runs `server/briefings.ts`; under Node, `server/index.ts` runs it on an interval. Free-plan limits keep each run to a few people (`BRIEFING_BATCH`, default 3), and briefings go out within three hours of the chosen time, so a run every 5 minutes serves several hundred people a morning; on the paid plan raise `BRIEFING_BATCH`.

People turn push on per device in **Account → Push notifications**, which also has a test button. Signing out turns it off for that device. A device that has push on stops scheduling its own local morning briefing, so only one arrives.

## Website (working now)

Web Push, encrypted per RFC 8291 and signed with VAPID (RFC 8292) in `server/push.ts`; `mobile/public/sw.js` shows the notifications. Works in Chrome, Edge and Firefox, and in Safari on iPhone/iPad (16.4+) only for My PA added to the Home Screen and opened from there.

- `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` are in `wrangler.toml`; `VAPID_PRIVATE_KEY` is a Cloudflare secret (and in `.env` for the local API). Changing the key pair means every browser has to turn push on again.
- Subscriptions are only accepted for the browsers' own push services (Google, Mozilla, Apple, Microsoft), so the server never sends to an address someone made up.

## Phones (ready, needs a one-time setup)

The app code is in place (`mobile/src/platform/push.ts`); it switches on once the app has an Expo project and is built outside Expo Go (Expo Go on Android cannot receive push). Until then Account shows that push comes in a coming update, and phones keep their local reminders and briefing. No server change is needed.

The build settings are ready in `mobile/eas.json` (`preview`: an installable Android APK or an internal iPhone build; `production`: for the stores), and both point at the live API. What needs you, because it signs in to your own accounts:

1. Create a free account at expo.dev. In `mobile/`: `npx eas-cli login`, then `npx eas-cli init` (it adds the project ID to `app.json`; if it says it cannot, add `"extra": { "eas": { "projectId": "…" } }` yourself) — or just tell Claude once you are logged in, and it does the rest.
2. Android: in the Firebase console (free), create a project and add an Android app with the package `com.adeltaha.mypa.expo`; put the downloaded `google-services.json` in `mobile/` and add `"googleServicesFile": "./google-services.json"` under `"android"` in `app.json`. Then `npx eas-cli credentials` → Android → upload the FCM V1 service account key (Firebase → Project settings → Service accounts → Generate new private key). Both files are in `.gitignore`.
3. iOS: an Apple Developer account ($99 a year); EAS creates the push key when it builds.
4. `npx eas-cli build --profile preview --platform android` (and `ios`), install the build from the link EAS gives, and turn push on in Account.
