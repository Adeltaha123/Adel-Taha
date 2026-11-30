import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { PublicError } from './public-error.js';

export class HttpError extends Error { constructor(public statusCode: number, message: string) { super(message); } }

/** Turns thrown errors into JSON responses; only deliberately public messages are shown for server failures. */
export function errorResponse(error: unknown, c: Context) {
  if (error instanceof z.ZodError) return c.json({ error: 'Invalid request', details: error.issues.map(i => i.message) }, 400);
  if (error instanceof SyntaxError) return c.json({ error: 'Invalid request', details: ['The body is not valid JSON.'] }, 400);
  const status = (error as HttpError).statusCode ?? 500;
  const message = status >= 500 && !(error instanceof PublicError) ? 'The server could not complete this request.' : (error as Error).message;
  if (status >= 500 && !(error instanceof PublicError)) console.error(error);
  return c.json({ error: message, ...(error instanceof PublicError && error.code ? { code: error.code } : {}) }, status as 400);
}

/** Parses a JSON body with a schema; an empty body counts as {}. */
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const text = await c.req.text();
  return schema.parse(text.trim() ? JSON.parse(text) : {});
}

/**
 * Where the caller's address comes from. Only a source that clients cannot forge is used, or one fake header per
 * request would get past every limit:
 * - cloudflare: CF-Connecting-IP, which Cloudflare sets itself (worker.ts);
 * - proxy: the last X-Forwarded-For entry, the one added by your own reverse proxy (TRUST_PROXY=1);
 * - socket: the connection itself (Node with no proxy in front).
 */
export type AddressSource = 'cloudflare' | 'proxy' | 'socket';
export function clientAddress(c: Context, source: AddressSource) {
  if (source === 'cloudflare') return c.req.header('cf-connecting-ip') ?? 'unknown';
  if (source === 'proxy') { const hops = c.req.header('x-forwarded-for')?.split(',').map(h => h.trim()).filter(Boolean); if (hops?.length) return hops[hops.length - 1]!; }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}
// The website keeps its sign-in in an HttpOnly cookie that page scripts cannot read, so an injected script could not
// carry the session away. Phones (and a website served from another address, as in development) send a bearer
// token instead. The cookie is only accepted with the app's own header, which other sites cannot send (it is not in
// the CORS allow-list) and, with SameSite=Strict, the browser never attaches the cookie to other sites' requests.
export const SESSION_COOKIE = 'mypa_session';
const TOKEN = /^[a-zA-Z0-9_-]{43}$/;
export const cookieClient = (c: Context) => c.req.header('x-mypa-client') === 'web-cookie';
/** The caller's session token, read the same way for signing in and for rate limits: a well-formed bearer token,
 * or the website's cookie (only with the website's own header). Anything else is no session at all. */
export function sessionToken(c: Context): { token: string; cookie: boolean } | null {
  const bearer = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1];
  if (bearer) return { token: bearer, cookie: false };
  const cookie = cookieClient(c) ? getCookie(c, SESSION_COOKIE) : undefined;
  return cookie && TOKEN.test(cookie) ? { token: cookie, cookie: true } : null;
}
/** A short fingerprint of the caller's sign-in, so a signed-in person is counted on their own. A made-up token gets a
 * fingerprint too, but only well-formed ones count, and the per-address limit still applies to every request. */
function sessionKey(c: Context) {
  const found = sessionToken(c);
  return found ? createHash('sha256').update(found.token).digest('base64url').slice(0, 22) : null;
}
const KEEP = 50_000; // Most windows kept in memory; a flood of new callers cannot grow it without bound.

/**
 * Fixed-window request limits kept in memory. `per: 'session'` counts each signed-in person on their own (many
 * mobile users share one carrier address, and must not use up each other's limit) and falls back to the address
 * when there is no sign-in. On Cloudflare each server location keeps its own counts; password guessing is also
 * limited per account in the database (see the login route), which holds everywhere.
 */
export function rateLimiter(enabled: boolean, source: AddressSource = 'socket') {
  const windows = new Map<string, { start: number; count: number; ms: number }>();
  let swept = Date.now();
  return (name: string, max: number, per: 'address' | 'session' = 'address', windowMs = 60_000): MiddlewareHandler => async (c, next) => {
    if (!enabled) return next();
    const now = Date.now();
    if (now - swept > 60_000 || windows.size > KEEP) {
      swept = now;
      for (const [k, w] of windows) if (now - w.start >= w.ms) windows.delete(k);
      for (const k of windows.keys()) { if (windows.size <= KEEP * 0.9) break; windows.delete(k); } // Oldest first.
    }
    const session = per === 'session' ? sessionKey(c) : null;
    const key = session ? `${name}:s:${session}` : `${name}:a:${clientAddress(c, source)}`;
    const current = windows.get(key);
    const window = current && now - current.start < windowMs ? current : { start: now, count: 0, ms: windowMs };
    window.count++; windows.set(key, window);
    if (window.count > max) {
      c.header('Retry-After', String(Math.ceil((window.start + windowMs - now) / 1000)));
      return c.json({ error: 'Too many requests. Please wait a minute and try again.', code: 'rate_limited' }, 429);
    }
    return next();
  };
}
