import type { Hono } from 'hono';
import { d1Db, migrate, type D1Database } from './db.js';
import { buildApp, DEFAULT_ORIGINS } from './app.js';
import { sendBriefings } from './briefings.js';

// The API on Cloudflare Workers with D1. Settings come from wrangler.toml [vars] and `wrangler secret put`.
interface Env { DB: D1Database; [setting: string]: unknown }
type Ctx = { waitUntil(work: Promise<unknown>): void };
let app: Hono | undefined;
// The shared code reads settings from process.env, as it does under Node.
const settings = (env: Env) => { for (const [key, value] of Object.entries(env)) if (typeof value === 'string') process.env[key] = value; };
export default {
  fetch(request: Request, env: Env, ctx: unknown) {
    if (!app) {
      settings(env);
      // Cloudflare sets CF-Connecting-IP itself, so it is the one address header here that callers cannot forge.
      app = buildApp(d1Db(env.DB), { origins: (env.API_ORIGINS as string | undefined)?.split(',').map(o => o.trim()) ?? DEFAULT_ORIGINS, addressSource: 'cloudflare' });
    }
    return app.fetch(request, env, ctx as never);
  },
  // The Cron Trigger in wrangler.toml: morning briefings that are due (server/briefings.ts).
  scheduled(_event: unknown, env: Env, ctx: Ctx) {
    settings(env);
    const db = d1Db(env.DB);
    ctx.waitUntil(migrate(db).then(() => sendBriefings(db)).catch(error => console.error('Morning briefings failed', error)));
  },
};
