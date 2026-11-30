# Expo Go (SDK 58)

My PA is the React Native application in `mobile/`. The same app is published as the website. The repository root holds the shared TypeScript API, shared code, and tests. Do not run Expo in the root.

## Open on a phone

1. Install an Expo Go build matching SDK 58 from https://expo.dev/go. Store availability can lag the SDK release. If your iPhone build does not support SDK 58, use Expo's supported installation path or an Expo development build; changing the app's sdkVersion field cannot fix a native SDK mismatch.
2. Run `npm ci` in the repository root, then `npm ci --prefix mobile`.
3. Copy `.env.example` to `.env` in the repository root and set `OPENAI_API_KEY` there to enable voice and AI chat. Never put it in mobile/.env.
4. Copy mobile/.env.example to mobile/.env. Its default `EXPO_PUBLIC_API_URL=auto` makes the phone use the computer that serves Expo, on API port 3001, so a changed Wi-Fi address needs no edit. For a deployed backend, set its HTTPS origin instead (no /api suffix).
5. Start the API (reachable from your phone) and Expo together:

```powershell
npm.cmd run expo:dev
```

It prints the API address and the `exp://` link, warns when `OPENAI_API_KEY` is missing, and writes a matching QR code to mobile/.expo/expo-go-qr.svg. Ctrl+C stops both servers.

`expo:dev` always points the app at the local API it starts (database `data/my-pa.sqlite`), whatever mobile/.env says, so testing never touches live accounts. To use the live server from Expo Go on purpose, run `npm.cmd run expo:dev -- --live` (uses the address in mobile/.env, phones only) or `npm.cmd run expo:start` (Expo only, no local API). The live server does not accept browsers on localhost, so the web version always needs the local API.

Scan the terminal QR with Expo Go on Android or the iPhone Camera. The computer and phone need network access to each other; allow Node on your private network if Windows Firewall prompts. Open `http://YOUR-PC-IP:3001/api/health` on the phone to diagnose backend connectivity. localhost on the phone is the phone itself. Restart Expo after changing .env.

If the default Metro port is occupied, run `npm --prefix mobile start -- --port 8083`. A tunnel for Metro does not automatically expose the API. Use a reachable HTTPS API when testing over different networks.

Local tasks, notes, habits, commands, overview, and focus timer work without configuring an API. Account, team, and AI features need it. New installations start in Arabic on a dedicated login/register page; Continue offline preserves guest access. Phones keep the sign-in token in SecureStore (Keychain / Keystore). The published website keeps its sign-in in an HttpOnly, SameSite=Strict cookie that page scripts cannot read, accepted by the API only with the app's own `X-MyPA-Client` header; a website talking to an API on another address (development) uses a bearer token in browser storage instead. Sessions saved as tokens before this move into the cookie on the next visit. The website is served with a strict Content-Security-Policy (`mobile/public/_headers`). The app PIN is a salted SHA-256 hash in SecureStore on phones and a 300,000-round PBKDF2 hash in browser storage on the website; from the fifth wrong PIN the keypad waits 30 s, doubling with each further wrong PIN up to 15 minutes, and the count survives restarts and reloads. On the website the PIN keeps the app private from people nearby; it cannot protect against someone who controls the browser itself. Records use their own AsyncStorage key. Log in and explicitly import device records to transfer them into a workspace. Signing in selects the personal workspace automatically. Previously saved native sessions restore their last cached workspace. Device records stay separate until explicitly imported. Edits queue database synchronization after one second; foreground polling and a manual sync button provide retries. Offline pending edits remain on the device.

## Features and current boundary

Native screens include a daily overview, workload counts, shareable summary, focus timer, task search/filtering/editing/checklists/assignment/undo, notes, habit check-ins, English/Arabic command previews, accounts, teams, invitations, and conflict resolution. The timer survives backgrounding by storing its end time; it does not send a background alarm.

Calendar export is not available. The app has a 4-digit PIN lock with optional phone unlock (Face ID, fingerprint, or the phone's own PIN/passcode); on the website, the browser's Face ID / fingerprint login is used where available. Expo Go cannot show the app's own Face ID permission text, so test Face ID in a development build. Expo Go also cannot load live speech recognition (`expo-speech-recognition`), so voice there records and uploads as before; a development build (`npx expo run:android` / `run:ios`, or EAS) shows words live while you speak. See [ASSISTANT.md](ASSISTANT.md). Task check-ins are local scheduled notifications. The Assistant uses a server-backed chat and voice workflow.

## Verification

```sh
npm run check
npm run expo:check
cd mobile
npx expo install --check
npx expo-doctor
npm run export
```

Run npm run test:expo from the root for Expo browser integration tests. The script builds the web preview with a disposable test API URL and starts a temporary API/static server. It does not change mobile/.env. The exported web preview is for tests; the website is built by the Publish web app workflow (see DEPLOYMENT.md).

Type checks and Android/iOS JavaScript exports do not prove hardware behavior. Test the SDK 58 project in Expo Go on both phones before release. Expo Go is a development client; signed store apps require separate build and release steps.

On a memory-constrained PC, keep tests and exports serial. Metro is configured for one worker. For a lower-memory native bundle check, run `node node_modules/expo/bin/cli export --platform android --no-minify --output-dir dist-android` from mobile with NODE_OPTIONS set to --max-old-space-size=256, then repeat for ios. These are validation bundles, not signed distribution packages.
