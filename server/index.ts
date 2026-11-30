import { serve } from '@hono/node-server';
import { createApi } from './node.js';
import { sendBriefings } from './briefings.js';

// The API under Node (a PC or VPS). Cloudflare runs the same app from worker.ts.
const api = await createApi({
  databasePath: process.env.API_DB ?? 'data/my-pa.sqlite',
  origins: process.env.API_ORIGINS?.split(',').map(value => value.trim()),
  // Browser tests sign up many accounts from one address; only their test server turns the limits off.
  rateLimit: process.env.API_RATE_LIMIT !== 'off',
  // Behind your own reverse proxy (nginx, Caddy), set TRUST_PROXY=1 so limits use the address it forwards; never
  // without one, or anyone could send a made-up X-Forwarded-For with each request and get past every limit.
  addressSource: process.env.TRUST_PROXY === '1' ? 'proxy' : 'socket',
});
const hostname = process.env.API_HOST ?? '127.0.0.1', port = Number(process.env.API_PORT ?? 3001);
const server = serve({ fetch: api.fetch, hostname, port }, info => console.log(`My PA API listening at http://${info.address}:${info.port}`));
// Every 5 minutes, as the Cron Trigger does on Cloudflare: morning briefings that are due (server/briefings.ts).
const briefings = setInterval(() => void sendBriefings(api.db).catch(error => console.error('Morning briefings failed', error)), 5 * 60_000);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { clearInterval(briefings); server.close(); void api.close().then(() => process.exit(0)); });
