// One small async database interface for both runtimes: node:sqlite on a PC or VPS, and Cloudflare D1 in the
// Worker. D1 has no interactive transactions, so writes that must happen together go through batch(), and
// writes that depend on what is stored are single conditional statements whose change counts are checked.
export type Value = string | number | null;
export type Statement = [sql: string, ...params: Value[]];
export interface Db {
  get<T>(sql: string, ...params: Value[]): Promise<T | undefined>;
  all<T>(sql: string, ...params: Value[]): Promise<T[]>;
  /** Returns how many rows changed. */
  run(sql: string, ...params: Value[]): Promise<number>;
  /** Runs all statements atomically and returns each one's change count. */
  batch(statements: Statement[]): Promise<number[]>;
}

/** Minimal shape of node:sqlite's DatabaseSync, so this file loads in the Worker without importing it. */
interface SyncDatabase {
  prepare(sql: string): { get(...p: Value[]): unknown; all(...p: Value[]): unknown[]; run(...p: Value[]): { changes: number | bigint } };
  exec(sql: string): void;
}
export function sqliteDb(db: SyncDatabase): Db {
  return {
    async get<T>(sql: string, ...params: Value[]) { return db.prepare(sql).get(...params) as T | undefined; },
    async all<T>(sql: string, ...params: Value[]) { return db.prepare(sql).all(...params) as T[]; },
    async run(sql, ...params) { return Number(db.prepare(sql).run(...params).changes); },
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const changes = statements.map(([sql, ...params]) => Number(db.prepare(sql).run(...params).changes));
        db.exec('COMMIT');
        return changes;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}

/** The part of Cloudflare's D1 binding used here (declared locally so Node and Worker types don't clash). */
interface D1Statement { bind(...params: Value[]): D1Statement; first<T>(): Promise<T | null>; all<T>(): Promise<{ results: T[] }>; run(): Promise<{ meta: { changes: number } }> }
export interface D1Database { prepare(sql: string): D1Statement; batch(statements: D1Statement[]): Promise<{ meta: { changes: number } }[]> }
export function d1Db(d1: D1Database): Db {
  const bind = (sql: string, params: Value[]) => d1.prepare(sql).bind(...params);
  return {
    async get<T>(sql: string, ...params: Value[]) { return (await bind(sql, params).first<T>()) ?? undefined; },
    async all<T>(sql: string, ...params: Value[]) { return (await bind(sql, params).all<T>()).results; },
    async run(sql, ...params) { return (await bind(sql, params).run()).meta.changes; },
    async batch(statements) {
      if (!statements.length) return [];
      return (await d1.batch(statements.map(([sql, ...params]) => bind(sql, params)))).map(result => result.meta.changes);
    },
  };
}

const TABLES = [
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id), personal INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS members (workspace_id TEXT NOT NULL REFERENCES workspaces(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL, PRIMARY KEY(workspace_id,user_id))',
  'CREATE TABLE IF NOT EXISTS invitations (hash TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS records (workspace_id TEXT NOT NULL REFERENCES workspaces(id), id TEXT NOT NULL, version INTEGER NOT NULL, deleted INTEGER NOT NULL, data TEXT, PRIMARY KEY(workspace_id,id))',
  'CREATE TABLE IF NOT EXISTS preferences (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires)',
  'CREATE TABLE IF NOT EXISTS ai_usage (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, month TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(user_id,month))',
  'CREATE TABLE IF NOT EXISTS oauth_identities (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), PRIMARY KEY(provider,subject))',
  'CREATE TABLE IF NOT EXISTS oauth_flows (id TEXT PRIMARY KEY, provider TEXT NOT NULL, poll_hash TEXT NOT NULL, state_hash TEXT UNIQUE NOT NULL, nonce TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL, user_id TEXT, link_user TEXT, handoff_hash TEXT, return_url TEXT)',
  // One row per successful AI or voice request, with OpenAI's token counts, for the admin panel's usage and cost.
  'CREATE TABLE IF NOT EXISTS ai_events (user_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, audio_seconds REAL NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS ai_events_at ON ai_events(at)',
  'CREATE INDEX IF NOT EXISTS ai_events_user ON ai_events(user_id, at)',
  'CREATE TABLE IF NOT EXISTS promo_codes (code TEXT PRIMARY KEY, plan TEXT NOT NULL, percent INTEGER NOT NULL, max_uses INTEGER, uses INTEGER NOT NULL DEFAULT 0, expires INTEGER, active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, note TEXT NOT NULL DEFAULT \'\')',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  // Wrong passwords per email in the current 15-minute window; see the login route in app.ts.
  'CREATE TABLE IF NOT EXISTS login_failures (email TEXT PRIMARY KEY, count INTEGER NOT NULL, started INTEGER NOT NULL)',
  // Push notifications (server/push.ts): one row per browser (Web Push) or phone (Expo token). id is a hash of the
  // endpoint or token, so subscribing again updates the row; language and time zone shape what is sent and when.
  'CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT, auth TEXT, language TEXT NOT NULL, tz TEXT NOT NULL, created INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id)',
  // The day (in the person's time zone) of the last AI morning briefing sent by push, so it goes once a day.
  'CREATE TABLE IF NOT EXISTS briefings_sent (user_id TEXT PRIMARY KEY, day TEXT NOT NULL)',
  // The same for the weekly review on Sundays (shared/review.ts).
  'CREATE TABLE IF NOT EXISTS reviews_sent (user_id TEXT PRIMARY KEY, day TEXT NOT NULL)',
  // Attached photos and files (server/files.ts): one row per file, its contents in base64 pieces of at most 512 KB,
  // so no request or database value comes near the limits. `complete` once every piece has arrived.
  'CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), created_by TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS files_workspace ON files(workspace_id)',
  'CREATE TABLE IF NOT EXISTS file_chunks (file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, n INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(file_id,n))',
  // One-time links sent by email (server/recovery.ts): kind 'verify' or 'reset', stored as a hash like sessions.
  'CREATE TABLE IF NOT EXISTS email_tokens (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS email_tokens_user ON email_tokens(user_id, kind)',
];
// Columns added after the first release; existing databases gain them in place.
const COLUMNS: [table: string, column: string, definition: string][] = [
  ['users', 'plan', "TEXT NOT NULL DEFAULT 'free'"],
  ['users', 'plan_until', 'INTEGER'],
  ['records', 'created_by', 'TEXT'], // NULL for records from before team roles; any member may change those.
  ['invitations', 'role', "TEXT NOT NULL DEFAULT 'member'"],
  ['oauth_flows', 'handoff_hash', 'TEXT'],
  ['oauth_flows', 'return_url', 'TEXT'],
  ['users', 'created', 'INTEGER'], // NULL for accounts made before it was recorded.
  ['users', 'last_seen', 'INTEGER'],
  ['users', 'disabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'promo_code', 'TEXT'], // The code the user entered, shown to the admin when activating a plan.
  ['oauth_flows', 'link_subject', 'TEXT'], // Provider account verified for a link flow; linked only at a valid hand-off.
  ['ai_usage', 'paid', 'INTEGER NOT NULL DEFAULT 0'], // Requests made while AI was unlimited (see useAi in plans.ts).
  ['users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0'], // 1 once the owner of the email proved it (server/recovery.ts).
  ['users', 'recovery_hash', 'TEXT'], // Hash of the account's one-time recovery code, if it has one (server/recovery.ts).
];
/** Creates or upgrades the schema; safe to run on every start. */
export async function migrate(db: Db) {
  for (const sql of TABLES) await db.run(sql);
  for (const [table, column, definition] of COLUMNS) {
    const existing = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!existing.some(c => c.name === column)) await db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
  // Google, Apple and Meta check the email before they sign anyone in, so those accounts count as verified.
  await db.run('UPDATE users SET email_verified=1 WHERE email_verified=0 AND id IN (SELECT user_id FROM oauth_identities)');
}
