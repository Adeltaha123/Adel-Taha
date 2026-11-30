import type { Context, Hono, MiddlewareHandler } from 'hono';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db.js';
import { HttpError, body } from './http.js';
import type { Role } from '../shared/plans.js';
import type { User, Workspace } from '../shared/api.js';

// Photos and files attached to tasks and notes. The app sends a file as base64 pieces of at most CHUNK characters
// (the device does the encoding, which keeps each request well inside the Worker's CPU limit, every request inside
// the 2 MB body limit, and every database value inside D1's 2 MB), and reads it back the same way. Each file belongs
// to a workspace: its members can read it, and anyone but a viewer can add one. Files live in the D1 database, which
// is 500 MB on Cloudflare's free plan, so each workspace may hold FILES_QUOTA_MB (default 25 MB) and each file at
// most 5 MB; the app shrinks photos before sending. For more room, move the pieces to R2 (see docs/FILES.md).

export const MAX_FILE = 5 * 1024 * 1024, CHUNK = 512 * 1024;
const quota = () => (Number(process.env.FILES_QUOTA_MB) || 25) * 1024 * 1024;
const fileId = z.string().regex(/^[a-zA-Z0-9_-]{10,64}$/);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
type Hooks = { workspaceFor: (c: Context) => Promise<{ user: User; workspace: Workspace; role: Role }>; limit: (name: string, max: number, per?: 'address' | 'session') => MiddlewareHandler };
type FileRow = { id: string; workspace_id: string; created_by: string; name: string; type: string; size: number; chunks: number; complete: number; created: number };

/** Statements that remove every file of a workspace (when it is deleted with an account). */
export const workspaceFileStatements = (workspaceId: string): [string, string][] => [
  ['DELETE FROM file_chunks WHERE file_id IN (SELECT id FROM files WHERE workspace_id=?)', workspaceId], ['DELETE FROM files WHERE workspace_id=?', workspaceId]];

export function registerFiles(app: Hono, db: Db, hooks: Hooks) {
  const find = async (c: Context) => {
    const { user, workspace, role } = await hooks.workspaceFor(c);
    const file = await db.get<FileRow>('SELECT * FROM files WHERE id=? AND workspace_id=?', fileId.parse(c.req.param('fileId')), workspace.id);
    if (!file) throw new HttpError(404, 'This file is no longer available.');
    return { user, workspace, role, file };
  };
  const usage = async (workspaceId: string) => (await db.get<{ used: number }>('SELECT COALESCE(SUM(size),0) AS used FROM files WHERE workspace_id=?', workspaceId))!.used;

  app.get('/api/workspaces/:id/files', async c => {
    const { workspace } = await hooks.workspaceFor(c);
    return c.json({ used: await usage(workspace.id), quota: quota(), maxFile: MAX_FILE });
  });
  // Starts a file: checks the role, the size and the workspace's room, and returns its id for the pieces.
  app.post('/api/workspaces/:id/files', hooks.limit('files', 60, 'session'), async c => {
    const { user, workspace, role } = await hooks.workspaceFor(c);
    if (role === 'viewer') throw new HttpError(403, 'Viewers cannot attach files.');
    const input = await body(c, z.object({ name: z.string().trim().min(1).max(200), type: z.string().max(100).regex(/^[\w.+-]+\/[\w.+-]+$|^$/), size: z.number().int().positive().max(MAX_FILE) }).strict());
    const now = Date.now();
    // Uploads left unfinished for a day (the app closed halfway) free their room.
    const stale = await db.all<{ id: string }>('SELECT id FROM files WHERE workspace_id=? AND complete=0 AND created<?', workspace.id, now - 86_400_000);
    for (const { id } of stale) await db.batch([['DELETE FROM file_chunks WHERE file_id=?', id], ['DELETE FROM files WHERE id=?', id]]);
    const id = randomBytes(16).toString('base64url'), chunks = Math.ceil(Math.ceil(input.size / 3) * 4 / CHUNK);
    // Added only if the workspace still has room, in one statement, so uploads at the same moment cannot pass it together.
    const added = await db.run('INSERT INTO files (id,workspace_id,created_by,name,type,size,chunks,complete,created) SELECT ?,?,?,?,?,?,?,0,? WHERE (SELECT COALESCE(SUM(size),0) FROM files WHERE workspace_id=?) + ? <= ?',
      id, workspace.id, user.id, input.name, input.type || 'application/octet-stream', input.size, chunks, now, workspace.id, input.size, quota());
    if (!added) throw new HttpError(413, `There is no room for this file: each workspace can hold ${Math.round(quota() / 1024 / 1024)} MB of attachments. Remove some you no longer need.`);
    return c.json({ id, chunks, chunkSize: CHUNK }, 201);
  });
  app.post('/api/workspaces/:id/files/:fileId/chunks/:n', async c => {
    const { user, file } = await find(c);
    const n = Number(c.req.param('n'));
    if (file.created_by !== user.id || file.complete) throw new HttpError(403, 'This upload cannot be changed.');
    if (!Number.isInteger(n) || n < 0 || n >= file.chunks) throw new HttpError(400, 'Unknown piece.');
    const { data } = await body(c, z.object({ data: z.string().min(1).max(CHUNK) }).strict());
    if (!BASE64.test(data) || (n < file.chunks - 1 && data.length !== CHUNK)) throw new HttpError(400, 'The file piece is not valid.');
    await db.run('INSERT INTO file_chunks (file_id,n,data) VALUES (?,?,?) ON CONFLICT(file_id,n) DO UPDATE SET data=excluded.data', file.id, n, data);
    // Complete once every piece is there; the stored size must match what the pieces hold.
    const pieces = await db.get<{ count: number; length: number }>('SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)),0) AS length FROM file_chunks WHERE file_id=?', file.id);
    const complete = pieces!.count === file.chunks;
    if (complete) {
      if (Math.abs(pieces!.length * 3 / 4 - file.size) > 2) { await db.batch([['DELETE FROM file_chunks WHERE file_id=?', file.id], ['DELETE FROM files WHERE id=?', file.id]]); throw new HttpError(400, 'The file did not arrive whole. Please attach it again.'); }
      await db.run('UPDATE files SET complete=1 WHERE id=?', file.id);
    }
    return c.json({ complete });
  });
  app.get('/api/workspaces/:id/files/:fileId', async c => {
    const { file } = await find(c);
    if (!file.complete) throw new HttpError(404, 'This file is still uploading or did not finish.');
    return c.json({ id: file.id, name: file.name, type: file.type, size: file.size, chunks: file.chunks });
  });
  app.get('/api/workspaces/:id/files/:fileId/chunks/:n', async c => {
    const { file } = await find(c);
    const row = await db.get<{ data: string }>('SELECT data FROM file_chunks WHERE file_id=? AND n=?', file.id, Number(c.req.param('n')));
    if (!row || !file.complete) throw new HttpError(404, 'This file is no longer available.');
    return c.json({ data: row.data });
  });
  // Removes a file: whoever added it, or the team's owner or an admin.
  app.post('/api/workspaces/:id/files/:fileId/delete', async c => {
    const { user, role, file } = await find(c);
    if (file.created_by !== user.id && role !== 'owner' && role !== 'admin') throw new HttpError(403, 'Only whoever added this file, or the team owner or an admin, can remove it.');
    await db.batch([['DELETE FROM file_chunks WHERE file_id=?', file.id], ['DELETE FROM files WHERE id=?', file.id]]);
    return c.json({ ok: true });
  });
}
