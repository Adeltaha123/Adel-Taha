# Deployment

Run `npm ci`, `npm ci --prefix mobile`, and `npm run expo:dev` locally. Copy .env.example to .env to change API settings. Keep environment files and databases out of Git.

## Shared backend

The live API runs on Cloudflare Workers with D1; see [CLOUDFLARE.md](CLOUDFLARE.md) for deploying (`npm run deploy`), secrets, limits, and backups.

The same API also runs under Node.js 22.15 or newer, for development or on your own server with persistent disk:

```sh
npm ci
npm run api:build
npm run api:start
```

Configure API_HOST, API_PORT, API_DB, and API_ORIGINS through .env or environment variables. API_ORIGINS is comma-separated and lists websites on *other* addresses allowed to call the API (for local development, `http://localhost:8081`); a website served from the API's own address needs no entry, and phone apps do not send an origin. The health endpoint is /api/health. Google/Apple sign-in may hand its result to Expo Go only with `OAUTH_ALLOW_EXPO_GO=1` (set automatically by `npm run expo:dev`), and then only to computers on the local network. Under Node, run one instance with persistent local disk and use SQLite-aware backups. Rate limits use the connection's own address; if the API sits behind your own reverse proxy (nginx, Caddy), set `TRUST_PROXY=1` so they use the address the proxy adds to `X-Forwarded-For`. Never set it without a proxy: anyone could then send a made-up address with each request and get past every limit.

## Website

The website is the Expo app built for the browser, served by the same Cloudflare Worker as the API, from one address (<https://mypa-api.mohamed-tamer.workers.dev>). `npm run deploy` builds it into `mobile/dist` with the API address built in and uploads both; see [CLOUDFLARE.md](CLOUDFLARE.md). Because site and API share an address, the website keeps its sign-in in an HttpOnly cookie, and `mobile/public/_headers` gives it a strict Content-Security-Policy (which only allows connections to that same address).

The old GitHub Pages address (`deploy/github-pages/index.html`) only forwards to the new one, carrying the device's offline items. `npm run server:address` and the `server-address` branch belong to an earlier setup where the website looked its API up; the published site no longer does.

To build the site locally: `npm run web:build` (output in mobile/dist). The browser tests build their own copy in `mobile/dist-test`, so they never replace the folder that is deployed.

## Phones

Set `EXPO_PUBLIC_API_URL` in mobile/.env to the public API origin (currently `https://mypa-api.mohamed-tamer.workers.dev`) and restart Expo with `npm run expo:start` (or `npm run expo:dev -- --live`; plain `expo:dev` always uses the local API so testing never changes live data). A phone's localhost refers to the phone, not the PC. Store builds need an Expo/EAS build with your Apple and Google developer accounts.

Before public release, complete account recovery/deletion, privacy disclosures, and device tests. Email services, store accounts, and signing credentials are not provisioned.
