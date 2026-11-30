import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { migrate, type Db, type Statement } from './db.js';
import { recordSchema } from './records.js';
import { registerAssistant, type AssistantOptions } from './assistant.js';
import { PublicError } from './public-error.js';
import { registerOAuth, type OAuthOptions } from './oauth.js';
import { HttpError, SESSION_COOKIE, body, cookieClient, errorResponse, rateLimiter, sessionToken, type AddressSource } from './http.js';
import { dummyCheck, hashPassword, needsRehash, newRecoveryCode, recoveryHash, verifyPassword } from './passwords.js';
import { ASSISTANT_NAME } from '../shared/assistant.js';
import { TEAM_MAX_MEMBERS, assignableRoles, canChangeMember, canManageTeam, canWrite, type Role } from '../shared/plans.js';
import { hasTeamSeat, planInfo, redeemPromo, requireTeamPlan, useAi } from './plans.js';
import { registerAdmin } from './admin.js';
import { allowedEndpoint, EXPO_TOKEN, notify, vapidFromEnv, type PushOptions } from './push.js';
import { mailer, type EmailOptions } from './email.js';
import { registerRecovery, sendVerification } from './recovery.js';
import { deleteAccount, hasPassword } from './account.js';
import { registerFiles } from './files.js';
import type { CloudRecord, User, Workspace } from '../shared/api.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const credentials = z.object({ email: z.string().email().max(254).transform(v => v.toLowerCase()), password: z.string().min(10).max(128) });
const registration = credentials.extend({ name: z.string().trim().min(1).max(80), language: z.enum(['en', 'ar']).optional() });
const idSchema = z.string().min(1).max(120).regex(/^[a-zA-Z0-9_-]+$/);
const syncSchema = z.object({ mutations: z.array(z.object({
  id: idSchema, expectedVersion: z.number().int().nonnegative(),
  data: z.record(z.string(), z.unknown()).nullable(),
})).max(100) });
const roleSchema = z.enum(['admin', 'member', 'viewer']);
const DAY_MS = 24 * 3600_000, SESSION_MS = 30 * DAY_MS;
const disabled = () => new HttpError(403, 'This account has been disabled. Contact the app owner.');
const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** addressSource: where callers' addresses can be read without being forged (see AddressSource in http.ts). */
export interface ApiOptions { origins?: string[]; rateLimit?: boolean; addressSource?: AddressSource; assistant?: AssistantOptions; oauth?: OAuthOptions; push?: PushOptions; email?: EmailOptions }
/** Runs `work` after the response: kept alive by Cloudflare's waitUntil, or simply left running under Node. */
function later(c: Context, work: Promise<unknown>) {
  const quiet = work.catch(() => {});
  try { c.executionCtx.waitUntil(quiet); } catch { /* Node has no execution context; the promise runs on its own. */ }
}
const short = (title: unknown) => { const chars = Array.from(String(title ?? '').trim()); return chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : chars.join(''); };
// Password guessing is limited per account, in the database, so it holds across every Cloudflare location and every
// address an attacker uses: after this many wrong passwords for one email, it waits until the window ends.
const LOGIN_FAILURES = 10, LOGIN_WINDOW_MS = 15 * 60_000;
export const DEFAULT_ORIGINS = ['http://localhost:8081', 'http://127.0.0.1:8081', 'https://adeltaha123.github.io'];

/** The whole API, independent of where it runs: server/node.ts serves it with node:sqlite, server/worker.ts on Cloudflare with D1. */
export function buildApp(db: Db, options: ApiOptions = {}) {
  const app = new Hono();
  const ready = migrate(db);
  const limiting = options.rateLimit !== false, limit = rateLimiter(limiting, options.addressSource ?? 'socket');
  app.onError(errorResponse);
  app.notFound(c => c.json({ error: 'Not found.' }, 404));
  app.use('*', cors({ origin: options.origins ?? DEFAULT_ORIGINS, allowMethods: ['GET', 'POST'], allowHeaders: ['Content-Type', 'Authorization'] }));
  app.use('*', async (c, next) => { await ready; await next(); c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff'); });
  // Each signed-in person gets their own 180 a minute (an open app syncs about twice a minute); an address shared by
  // many people on one mobile carrier gets a higher ceiling that still stops floods.
  app.use('/api/*', limit('address', 600));
  app.use('/api/*', limit('all', 180, 'session'));
  app.use('/api/*', async (c, next) => c.req.path === '/api/assistant/transcribe' ? next() : bodyLimit({ maxSize: 2 * 1024 * 1024, onError: c => c.json({ error: 'Request is too large.' }, 413) })(c, next));

  // Session cookies (see sessionToken in http.ts). Secure whenever the request arrived over HTTPS, including behind
  // your own TLS proxy (TRUST_PROXY=1 and X-Forwarded-Proto).
  function writeSessionCookie(c: Context, token: string, maxAgeMs: number) {
    const https = new URL(c.req.url).protocol === 'https:' || (options.addressSource === 'proxy' && c.req.header('x-forwarded-proto') === 'https');
    setCookie(c, SESSION_COOKIE, token, { path: '/api', httpOnly: true, sameSite: 'Strict', secure: https, maxAge: Math.floor(maxAgeMs / 1000) });
  }
  async function userFor(c: Context): Promise<User> {
    const found = sessionToken(c);
    if (!found) throw new HttpError(401, 'Sign in to continue.');
    const { token } = found;
    const now = Date.now();
    const row = await db.get<User & { expires: number; disabled: number; last_seen: number | null; email_verified: number; has_recovery: number }>('SELECT u.id,u.email,u.name,u.disabled,u.last_seen,u.email_verified,u.recovery_hash IS NOT NULL AS has_recovery,s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires>?', hash(token), now);
    if (!row) throw new HttpError(401, 'Your session expired. Sign in again.');
    if (row.disabled) throw disabled();
    // Sliding expiry: a session in use is renewed (at most daily), so people sign in once per device.
    if (row.expires - now < SESSION_MS - DAY_MS) {
      await db.run('UPDATE sessions SET expires=? WHERE hash=?', now + SESSION_MS, hash(token));
      if (found.cookie) writeSessionCookie(c, token, SESSION_MS); // The cookie's own expiry follows.
    }
    // "Last active" for the admin panel, written at most hourly to keep database writes low.
    if (!row.last_seen || now - row.last_seen > 3600_000) await db.run('UPDATE users SET last_seen=? WHERE id=?', now, row.id);
    return { id: row.id, email: row.email, name: row.name, verified: Boolean(row.email_verified), hasRecovery: Boolean(row.has_recovery) };
  }
  const mail = mailer(options.email);
  // Password guessing (and recovery-code guessing, server/recovery.ts) is limited per account: every attempt is counted
  // before anything is checked, in one statement, so guesses sent at the same moment cannot all pass a check that runs
  // before any of them is counted. Counted for every email, registered or not, so the lock reveals nothing.
  async function countAttempt(c: Context, email: string) {
    if (!limiting) return;
    const now = Date.now();
    await db.run('DELETE FROM login_failures WHERE started<=?', now - LOGIN_WINDOW_MS); // Windows that have ended start over.
    // The count comes back from the same statement that raises it, so each attempt sees its own number.
    const attempts = await db.get<{ count: number; started: number }>('INSERT INTO login_failures (email,count,started) VALUES (?,1,?) ON CONFLICT(email) DO UPDATE SET count=count+1 RETURNING count,started', email, now);
    if (attempts && attempts.count > LOGIN_FAILURES) {
      const seconds = Math.max(1, Math.ceil((attempts.started + LOGIN_WINDOW_MS - now) / 1000));
      c.header('Retry-After', String(seconds));
      throw new PublicError(429, `Too many wrong passwords for this account. Try again in ${Math.ceil(seconds / 60)} minutes.`, 'login_locked');
    }
  }
  const clearAttempts = async (email: string) => { if (limiting) await db.run('DELETE FROM login_failures WHERE email=?', email); };
  async function workspaceFor(c: Context): Promise<{ user: User; workspace: Workspace; role: Role }> {
    const user = await userFor(c);
    const id = idSchema.parse(c.req.param('id'));
    const row = await db.get<Workspace & { role: Role }>('SELECT w.id,w.name,w.owner_id AS ownerId,w.personal,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE w.id=? AND m.user_id=?', id, user.id);
    if (!row) throw new HttpError(404, 'Workspace not found.');
    const { role, ...workspace } = row;
    return { user, workspace: { ...workspace, personal: Boolean(row.personal) }, role };
  }
  /** The statements that create a workspace with its owner, for a batch with whatever else must happen together. */
  function workspaceStatements(userId: string, name: string, personal: boolean) {
    const workspace = { id: randomUUID(), name, ownerId: userId, personal };
    const statements: Statement[] = [
      ['INSERT INTO workspaces VALUES (?,?,?,?)', workspace.id, name, userId, Number(personal)],
      ['INSERT INTO members VALUES (?,?,?)', workspace.id, userId, 'owner'],
    ];
    return { workspace, statements };
  }
  /** Starts a session. The website (with its header) gets it as a cookie and no token in the body. */
  async function session(user: User, c?: Context): Promise<{ token?: string; user: User }> {
    const token = randomBytes(32).toString('base64url');
    await db.batch([['DELETE FROM sessions WHERE expires<=?', Date.now()], ['INSERT INTO sessions VALUES (?,?,?)', hash(token), user.id, Date.now() + SESSION_MS]]);
    if (c && cookieClient(c)) { writeSessionCookie(c, token, SESSION_MS); return { user }; }
    return { token, user };
  }

  registerAssistant(app, userFor, limit, options.assistant, user => useAi(db, user.id));
  registerOAuth(app, db, { session, workspaceStatements, userFor, limit }, options.oauth);
  app.get('/api/health', c => c.json({ ok: true }));
  app.get('/api/plan', async c => c.json(await planInfo(db, (await userFor(c)).id)));
  app.post('/api/plan/promo', limit('promo', 10, 'session'), async c => {
    const user = await userFor(c), { code } = await body(c, z.object({ code: z.string().trim().min(1).max(40) }));
    await redeemPromo(db, user.id, code);
    return c.json(await planInfo(db, user.id));
  });

  // Per-user settings (not per workspace), so they follow the person to every device and are never shared with a team.
  const preferences = z.object({ language: z.enum(['en', 'ar']).optional(), theme: z.enum(['system', 'light', 'dark']).optional(), assistantName: z.string().trim().regex(ASSISTANT_NAME).optional(),
    briefing: z.object({ on: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), review: z.boolean().optional() }).strict().optional() }).strict(); // The morning briefing and weekly review (shared/briefing.ts).
  app.get('/api/preferences', async c => {
    const row = await db.get<{ data: string }>('SELECT data FROM preferences WHERE user_id=?', (await userFor(c)).id);
    return c.json(row ? JSON.parse(row.data) : {});
  });
  app.post('/api/preferences', async c => {
    const user = await userFor(c), next = await body(c, preferences);
    const row = await db.get<{ data: string }>('SELECT data FROM preferences WHERE user_id=?', user.id);
    const merged = { ...(row ? JSON.parse(row.data) : {}), ...next };
    await db.run('INSERT INTO preferences VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data', user.id, JSON.stringify(merged));
    return c.json(merged);
  });

  const taken = () => new HttpError(409, mail.enabled ? 'Unable to register with this email. Try signing in, or use "Forgot password?".' : 'Unable to register with this email. Try signing in.');
  app.post('/api/auth/register', limit('auth', 30), async c => {
    const input = await body(c, registration);
    if (await db.get('SELECT id FROM users WHERE email=?', input.email)) throw taken();
    const user = { id: randomUUID(), name: input.name, email: input.email };
    const personal = workspaceStatements(user.id, 'Personal', true);
    // The email column is unique, so a registration racing this one fails here instead of creating a second account.
    // Every new account gets a recovery code for "forgot password", shown once in the answer (server/recovery.ts).
    const recoveryCode = newRecoveryCode();
    try { await db.batch([['INSERT INTO users (id,email,name,password,created,recovery_hash) VALUES (?,?,?,?,?,?)', user.id, user.email, user.name, await hashPassword(input.password), Date.now(), recoveryHash(recoveryCode)], ...personal.statements]); }
    catch (error) { if (/UNIQUE/i.test(String(error))) throw taken(); throw error; }
    later(c, sendVerification(db, mail, user, input.language ?? 'ar')); // After the response; nothing waits on email.
    return c.json({ ...await session({ ...user, verified: false, hasRecovery: true }, c), recoveryCode }, 201);
  });
  app.post('/api/auth/login', limit('auth', 30), async c => {
    const input = await body(c, credentials);
    await countAttempt(c, input.email); // A correct password clears the count below.
    const row = await db.get<{ id: string; name: string; email: string; password: string; disabled: number; email_verified: number; has_recovery: number }>('SELECT id,name,email,password,disabled,email_verified,recovery_hash IS NOT NULL AS has_recovery FROM users WHERE email=?', input.email);
    const wrong = () => new HttpError(401, 'Email or password is incorrect.');
    if (!row) { await dummyCheck(input.password); throw wrong(); }
    if (!await verifyPassword(input.password, row.password)) throw wrong();
    await clearAttempts(input.email);
    if (row.disabled) throw disabled();
    if (needsRehash(row.password)) await db.run('UPDATE users SET password=? WHERE id=?', await hashPassword(input.password), row.id);
    return c.json(await session({ id: row.id, name: row.name, email: row.email, verified: Boolean(row.email_verified), hasRecovery: Boolean(row.has_recovery) }, c));
  });
  app.get('/api/auth/me', async c => c.json(await userFor(c)));
  // Ends the session if there is one, and always clears the website's cookie: a session that has already expired or
  // been ended elsewhere must not leave a dead cookie behind for 30 days.
  app.post('/api/auth/logout', async c => {
    const found = sessionToken(c);
    if (found) await db.run('DELETE FROM sessions WHERE hash=?', hash(found.token));
    if (cookieClient(c)) writeSessionCookie(c, '', 0);
    return c.json({ ok: true });
  });
  // Deleting the account (server/account.ts). It needs the password, or, for accounts made with Google/Apple/Meta that
  // have none, the account's email typed out, so a phone left signed in cannot lose the account with one tap. Wrong
  // passwords count toward the same lock as sign-in. Not 401 when refused: that would sign the app out.
  app.get('/api/auth/delete', async c => {
    const user = await userFor(c);
    const row = await db.get<{ password: string }>('SELECT password FROM users WHERE id=?', user.id);
    return c.json({ needsPassword: hasPassword(row?.password ?? '') });
  });
  app.post('/api/auth/delete', limit('auth', 30), async c => {
    const user = await userFor(c);
    const input = await body(c, z.object({ password: z.string().max(128).optional(), email: z.string().max(254).optional() }).strict());
    const row = (await db.get<{ password: string }>('SELECT password FROM users WHERE id=?', user.id))!;
    if (hasPassword(row.password)) {
      await countAttempt(c, user.email);
      if (!input.password || !await verifyPassword(input.password, row.password)) throw new HttpError(403, 'The password is not correct.');
    } else if ((input.email ?? '').trim().toLowerCase() !== user.email.toLowerCase()) throw new HttpError(403, 'Type your account\'s email exactly to confirm.');
    const handedOver = await deleteAccount(db, user.id);
    if (cookieClient(c)) writeSessionCookie(c, '', 0);
    for (const team of handedOver) later(c, notify(db, [team.to], language => language === 'ar'
      ? { title: '👑 بقيت صاحب الفريق', body: `${user.name} حذف حسابه، فبقيت صاحب فريق «${team.name}».`, tag: `owner-${team.workspace}` }
      : { title: '👑 You now own a team', body: `${user.name} deleted their account, so you now own “${team.name}”.`, tag: `owner-${team.workspace}` }, push));
    return c.json({ ok: true });
  });
  // A website session saved as a token (before cookies) moves into the cookie, so nobody is signed out by the change.
  app.post('/api/auth/cookie', async c => {
    const user = await userFor(c), found = sessionToken(c)!;
    if (!cookieClient(c)) throw new HttpError(400, 'Only the website keeps its sign-in in a cookie.');
    const row = await db.get<{ expires: number }>('SELECT expires FROM sessions WHERE hash=?', hash(found.token));
    writeSessionCookie(c, found.token, Math.max(0, (row?.expires ?? 0) - Date.now()));
    return c.json({ user });
  });

  app.get('/api/workspaces', async c => {
    const user = await userFor(c);
    const rows = await db.all<Workspace>('SELECT w.id,w.name,w.owner_id AS ownerId,w.personal FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE m.user_id=? ORDER BY w.personal DESC,w.name', user.id);
    return c.json(rows.map(w => ({ ...w, personal: Boolean(w.personal) })));
  });
  app.post('/api/workspaces', async c => {
    const user = await userFor(c);
    const { name } = await body(c, z.object({ name: z.string().trim().min(1).max(80) }));
    await requireTeamPlan(db, user.id);
    const team = workspaceStatements(user.id, name, false);
    await db.batch(team.statements);
    return c.json(team.workspace, 201);
  });
  app.get('/api/workspaces/:id/members', async c => {
    const { workspace } = await workspaceFor(c);
    return c.json(await db.all("SELECT u.id,u.name,u.email,m.role FROM users u JOIN members m ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END,u.name", workspace.id));
  });
  const memberCount = async (workspaceId: string) => (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM members WHERE workspace_id=?', workspaceId))!.n;
  const teamFull = () => new PublicError(403, `This team already has ${TEAM_MAX_MEMBERS} members, the Team plan limit.`, 'team_full');
  app.post('/api/workspaces/:id/invitations', async c => {
    const { workspace, role } = await workspaceFor(c);
    const { role: invited } = await body(c, z.object({ role: roleSchema.default('member') }));
    if (workspace.personal || !canManageTeam(role)) throw new HttpError(403, 'Only the team owner or an admin can invite people.');
    if (!assignableRoles(role).includes(invited)) throw new HttpError(403, 'Only the team owner can invite admins.');
    await requireTeamPlan(db, workspace.ownerId);
    if (await memberCount(workspace.id) >= TEAM_MAX_MEMBERS) throw teamFull();
    const code = randomBytes(24).toString('base64url');
    await db.batch([['DELETE FROM invitations WHERE expires<=?', Date.now()], ['INSERT INTO invitations (hash,workspace_id,expires,role) VALUES (?,?,?,?)', hash(code), workspace.id, Date.now() + 7 * 86400_000, invited]]);
    return c.json({ code, expiresInDays: 7, role: invited });
  });
  /** Checks that the actor may change this member and returns the member's current role. */
  async function manageable(c: Context) {
    const { workspace, role, user } = await workspaceFor(c);
    const userId = idSchema.parse(c.req.param('userId'));
    const target = await db.get<{ role: Role }>('SELECT role FROM members WHERE workspace_id=? AND user_id=?', workspace.id, userId);
    if (!target) throw new HttpError(404, 'Member not found.');
    return { workspace, role, user, userId, target: target.role };
  }
  app.post('/api/workspaces/:id/members/:userId/role', async c => {
    const { workspace, role, userId, target } = await manageable(c);
    const { role: next } = await body(c, z.object({ role: roleSchema }));
    if (workspace.personal || !canChangeMember(role, target) || !assignableRoles(role).includes(next)) throw new HttpError(403, 'You cannot give this member that role.');
    await db.run('UPDATE members SET role=? WHERE workspace_id=? AND user_id=?', next, workspace.id, userId);
    return c.json({ ok: true });
  });
  // Removes a member, or lets members other than the owner leave. Their tasks stay with the team.
  app.post('/api/workspaces/:id/members/:userId/remove', async c => {
    const { workspace, role, user, userId, target } = await manageable(c);
    const leaving = userId === user.id && target !== 'owner';
    if (workspace.personal || (!leaving && !canChangeMember(role, target))) throw new HttpError(403, 'You cannot remove this member.');
    await db.run('DELETE FROM members WHERE workspace_id=? AND user_id=?', workspace.id, userId);
    return c.json({ ok: true });
  });
  app.post('/api/invitations/join', async c => {
    const user = await userFor(c);
    const { code } = await body(c, z.object({ code: z.string().min(20).max(100) }));
    const invite = await db.get<{ workspace_id: string; role: Role }>('SELECT workspace_id,role FROM invitations WHERE hash=? AND expires>?', hash(code), Date.now());
    if (!invite) throw new HttpError(404, 'Invitation is invalid, expired, or already used.');
    // Already a member: nothing to do, and the code stays usable for someone else.
    if (await db.get('SELECT 1 FROM members WHERE workspace_id=? AND user_id=?', invite.workspace_id, user.id)) return c.json({ workspaceId: invite.workspace_id });
    // The owner's Team plan must still be active, and it covers TEAM_MAX_MEMBERS people across all of their teams.
    const owner = (await db.get<{ owner_id: string }>('SELECT owner_id FROM workspaces WHERE id=?', invite.workspace_id))!.owner_id;
    await requireTeamPlan(db, owner);
    // Joining is one atomic batch: the member is added only while the code still exists and the team and the plan
    // both have room, and the code is used up only if the member was added. Joins at the same moment are taken one
    // after the other, so they can neither share one code nor go past the limits together. A refused join leaves the
    // code usable for when there is room.
    const ownerTeams = "SELECT m.user_id FROM members m JOIN workspaces w ON w.id=m.workspace_id WHERE w.owner_id=? AND w.personal=0";
    const [added] = await db.batch([
      [`INSERT INTO members (workspace_id,user_id,role) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM invitations WHERE hash=? AND expires>?)
          AND (SELECT COUNT(*) FROM members WHERE workspace_id=?) < ?
          AND ((SELECT COUNT(DISTINCT user_id) FROM (${ownerTeams})) < ? OR ? IN (${ownerTeams}))`,
        invite.workspace_id, user.id, invite.role, hash(code), Date.now(), invite.workspace_id, TEAM_MAX_MEMBERS, owner, TEAM_MAX_MEMBERS, user.id, owner],
      ['DELETE FROM invitations WHERE hash=? AND EXISTS (SELECT 1 FROM members WHERE workspace_id=? AND user_id=?)', hash(code), invite.workspace_id, user.id],
    ]);
    if (!added) {
      if (await memberCount(invite.workspace_id) >= TEAM_MAX_MEMBERS) throw teamFull();
      if (!await hasTeamSeat(db, owner, user.id, TEAM_MAX_MEMBERS)) throw new PublicError(403, `This Team plan already covers ${TEAM_MAX_MEMBERS} people across its teams.`, 'plan_seats');
      throw new HttpError(404, 'Invitation is invalid, expired, or already used.');
    }
    // Tell the team's owner and admins who joined.
    later(c, (async () => {
      const team = await db.get<{ name: string }>('SELECT name FROM workspaces WHERE id=?', invite.workspace_id);
      const leads = (await db.all<{ user_id: string }>("SELECT user_id FROM members WHERE workspace_id=? AND role IN ('owner','admin') AND user_id<>?", invite.workspace_id, user.id)).map(r => r.user_id);
      await notify(db, leads, language => language === 'ar' ? { title: '👋 عضو جديد', body: `${user.name} انضم لفريق «${team?.name ?? ''}»`, tag: 'joined' } : { title: '👋 New team member', body: `${user.name} joined “${team?.name ?? ''}”`, tag: 'joined' }, push);
    })());
    return c.json({ workspaceId: invite.workspace_id });
  });

  app.post('/api/workspaces/:id/sync', async c => {
    const { workspace, role, user } = await workspaceFor(c);
    const { mutations } = await body(c, syncSchema);
    if (new Set(mutations.map(m => m.id)).size !== mutations.length) throw new HttpError(400, 'Duplicate record IDs.');
    const members = new Set((await db.all<{ user_id: string }>('SELECT user_id FROM members WHERE workspace_id=?', workspace.id)).map(m => m.user_id));
    // Each record is checked on its own: an invalid one is reported back and skipped, so it cannot block the
    // rest of the batch (one oversized note or chat used to fail every sync for the whole workspace).
    const invalid: { id: string; error: string }[] = [];
    const problem = (mutation: typeof mutations[number]) => {
      const data = mutation.data;
      if (!data) return null;
      // Audio blobs and their device-specific database references remain local.
      delete data.audioId;
      if (data.id !== mutation.id || !['task', 'note', 'habit', 'voice', 'conversation', 'comment'].includes(String(data.kind))) return 'Unsupported record. Device security settings cannot be synced.';
      const parsed = recordSchema.safeParse(data);
      if (!parsed.success) return parsed.error.issues.map(i => `${i.path.join('.') || 'record'}: ${i.message}`).join('; ').slice(0, 300);
      if (JSON.stringify(data).length > 100_000) return 'Record is too large.';
      if (data.assigneeId && !members.has(String(data.assigneeId))) return 'Assignee must be a workspace member.';
      return null;
    };
    const accepted = mutations.filter(mutation => {
      const error = problem(mutation);
      if (error) invalid.push({ id: mutation.id, error });
      return !error;
    });
    type Stored = { id: string; version: number; data: string | null; deleted: number; created_by: string | null };
    const stored = new Map<string, Stored>();
    for (const ids of chunks(accepted.map(m => m.id), 90)) { // D1 allows at most 100 bound parameters per query.
      for (const row of await db.all<Stored>(`SELECT id,version,data,deleted,created_by FROM records WHERE workspace_id=? AND id IN (${ids.map(() => '?').join(',')})`, workspace.id, ...ids)) stored.set(row.id, row);
    }
    // Changes the member's role does not allow are rejected; the app restores the stored version. Each write only
    // applies if the stored version is still the one checked here, so concurrent syncs turn into conflicts.
    const conflicts: string[] = [], rejected: string[] = [], writes: { id: string; statement: Statement }[] = [];
    for (const mutation of accepted) {
      const existing = stored.get(mutation.id);
      const serialized = mutation.data ? JSON.stringify(mutation.data) : null, deleted = Number(mutation.data === null);
      // An identical retry is already applied, including when the previous response was lost.
      if (existing && existing.data === serialized && Boolean(existing.deleted) === (mutation.data === null)) continue;
      // A comment is always in the name of whoever adds it, and stays theirs (members cannot change others' anyway).
      if (mutation.data?.kind === 'comment' && mutation.data.by !== user.id && (!existing?.data || JSON.parse(existing.data).by !== mutation.data.by)) { rejected.push(mutation.id); continue; }
      if (!workspace.personal && !canWrite(role, user.id, existing ? { createdBy: existing.created_by, data: existing.data ? JSON.parse(existing.data) : null } : null, mutation.data)) { rejected.push(mutation.id); continue; }
      if ((existing?.version ?? 0) !== mutation.expectedVersion) { conflicts.push(mutation.id); continue; }
      writes.push({ id: mutation.id, statement: existing
        ? ['UPDATE records SET version=version+1,deleted=?,data=? WHERE workspace_id=? AND id=? AND version=?', deleted, serialized, workspace.id, mutation.id, existing.version]
        : ['INSERT INTO records (workspace_id,id,version,deleted,data,created_by) VALUES (?,?,1,?,?,?) ON CONFLICT(workspace_id,id) DO NOTHING', workspace.id, mutation.id, deleted, serialized, user.id] });
    }
    const changed = await db.batch(writes.map(w => w.statement));
    writes.forEach((w, i) => { if (!changed[i]) conflicts.push(w.id); });
    // Push to the people a saved change concerns, never to whoever made it: a task assigned to you, or a task you
    // assigned to someone else being completed. The next occurrence of a repeating task is not a new assignment.
    if (!workspace.personal) {
      const next = new Map(accepted.map(m => [m.id, m.data]));
      const told: { to: string; kind: 'assigned' | 'done'; title: string }[] = [], comments: { taskId: string; text: string }[] = [];
      writes.forEach((w, i) => {
        if (!changed[i]) return;
        const before = stored.get(w.id), old = before?.data ? JSON.parse(before.data) as Record<string, unknown> : null, now = next.get(w.id);
        if (now?.kind === 'comment' && !old) comments.push({ taskId: String(now.taskId), text: short(now.text) });
        if (!now || now.kind !== 'task') return;
        const assignee = typeof now.assigneeId === 'string' ? now.assigneeId : '';
        if (assignee && assignee !== user.id && assignee !== old?.assigneeId && members.has(assignee) && !(old === null && now.series)) told.push({ to: assignee, kind: 'assigned', title: short(now.title) });
        const creator = before?.created_by;
        if (now.done && old && !old.done && creator && creator !== user.id && assignee && assignee !== creator) told.push({ to: creator, kind: 'done', title: short(now.title) });
      });
      for (const event of told) later(c, notify(db, [event.to], language => event.kind === 'assigned'
        ? language === 'ar' ? { title: '📌 مهمة جديدة ليك', body: `${user.name} أسند لك «${event.title}» في ${workspace.name}`, tag: `task-${event.title}` } : { title: '📌 New task for you', body: `${user.name} assigned you “${event.title}” in ${workspace.name}`, tag: `task-${event.title}` }
        : language === 'ar' ? { title: '✅ اتعملت', body: `${user.name} خلّص «${event.title}»`, tag: `done-${event.title}` } : { title: '✅ Done', body: `${user.name} finished “${event.title}”`, tag: `done-${event.title}` }, push));
      // A new comment tells the task's assignee and whoever created it (not the commenter).
      for (const comment of comments) later(c, (async () => {
        const row = await db.get<{ data: string | null; created_by: string | null }>('SELECT data,created_by FROM records WHERE workspace_id=? AND id=? AND deleted=0', workspace.id, comment.taskId);
        const taskData = row?.data ? JSON.parse(row.data) as Record<string, unknown> : null;
        if (!taskData) return;
        const to = [...new Set([taskData.assigneeId, row!.created_by].filter((id): id is string => typeof id === 'string' && id !== user.id && members.has(id)))];
        const title = short(taskData.title);
        await notify(db, to, language => language === 'ar' ? { title: `💬 ${user.name} علّق`, body: `على «${title}»: ${comment.text}`, tag: `comment-${comment.taskId}` } : { title: `💬 ${user.name} commented`, body: `On “${title}”: ${comment.text}`, tag: `comment-${comment.taskId}` }, push);
      })());
    }
    const rows = await db.all<{ id: string; version: number; deleted: number; data: string | null }>('SELECT id,version,deleted,data FROM records WHERE workspace_id=?', workspace.id);
    const records: CloudRecord[] = rows.map(row => ({ id: String(row.id), version: Number(row.version), deleted: Boolean(row.deleted), data: row.data ? JSON.parse(String(row.data)) : null }));
    return c.json({ records, conflicts, rejected, invalid });
  });

  registerFiles(app, db, { workspaceFor, limit }); // Attachments (server/files.ts).

  // Push notifications (server/push.ts). A browser or phone subscribes for the signed-in account; the API then tells
  // people about changes that concern them. Sending happens after the response (waitUntil on Cloudflare), so it
  // never slows a request down.
  const push = options.push ?? {};
  const validZone = (tz: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
  const deviceFields = { language: z.enum(['en', 'ar']), tz: z.string().max(64).refine(validZone, 'Unknown time zone.') };
  const pushSubscription = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('web'), endpoint: z.string().max(1000).refine(allowedEndpoint, 'Unsupported push service.'), keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/) }), ...deviceFields }).strict(),
    z.object({ kind: z.literal('expo'), token: z.string().regex(EXPO_TOKEN), ...deviceFields }).strict(),
  ]);
  app.get('/api/push/key', c => { const vapid = push.vapid ?? vapidFromEnv(); return vapid ? c.json({ key: vapid.publicKey }) : c.json({ error: 'Push notifications are not set up on the server.' }, 503); });
  app.post('/api/push/subscribe', limit('push', 20, 'session'), async c => {
    const user = await userFor(c), input = await body(c, pushSubscription);
    const endpoint = input.kind === 'web' ? input.endpoint : input.token;
    // The same browser or phone subscribing again (or for another account) updates its one row.
    await db.batch([
      ['INSERT INTO push_subscriptions (id,user_id,kind,endpoint,p256dh,auth,language,tz,created) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,language=excluded.language,tz=excluded.tz',
        hash(endpoint), user.id, input.kind, endpoint, input.kind === 'web' ? input.keys.p256dh : null, input.kind === 'web' ? input.keys.auth : null, input.language, input.tz, Date.now()],
      // At most 10 devices per account: the oldest go first.
      ['DELETE FROM push_subscriptions WHERE user_id=? AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id=? ORDER BY created DESC LIMIT 10)', user.id, user.id],
    ]);
    return c.json({ ok: true });
  });
  app.post('/api/push/unsubscribe', async c => {
    const user = await userFor(c), { endpoint } = await body(c, z.object({ endpoint: z.string().min(1).max(1000) }));
    await db.run('DELETE FROM push_subscriptions WHERE id=? AND user_id=?', hash(endpoint), user.id);
    return c.json({ ok: true });
  });
  app.post('/api/push/test', limit('push-test', 5, 'session'), async c => {
    const user = await userFor(c);
    return c.json(await notify(db, [user.id], language => language === 'ar'
      ? { title: 'My PA 🔔', body: 'الإشعارات شغالة على الجهاز ده.', tag: 'test' }
      : { title: 'My PA 🔔', body: 'Notifications are working on this device.', tag: 'test' }, push));
  });

  registerRecovery(app, db, mail, { userFor, session, limit, later, countAttempt, clearAttempts });
  registerAdmin(app, db, { userFor, limit });
  return app;
}
