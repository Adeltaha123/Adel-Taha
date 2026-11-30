import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiDatabase, createApi } from '../server/node.js';
import { setPlan } from '../server/plans.js';
import type { User, Workspace } from '../shared/api.js';

async function setup() {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  const as = (token:string) => ({ authorization:`Bearer ${token}` });
  const register = async (email:string) => (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email, name:email.split('@')[0], password:'correct-horse-123' } })).json<{ token:string; user:User }>();
  const post = (token:string, url:string, payload:unknown = {}) => api.inject({ method:'POST', url, headers:as(token), payload });
  const get = (token:string, url:string) => api.inject({ url, headers:as(token) });
  return { api, db:apiDatabase(api), as, register, post, get };
}
const task = (id:string, extra:Record<string,unknown> = {}) => ({ id, expectedVersion:0, data:{ id, kind:'task', title:id, done:false, ...extra } });

test('deleting an account needs the password, then removes everything that was only the person\'s', async () => {
  const { api, db, register, post, get } = await setup();
  try {
    const alice = await register('alice@example.test'), bob = await register('bob@example.test');
    const personal = (await get(alice.token, '/api/workspaces')).json<Workspace[]>()[0]!;
    assert.equal((await post(alice.token, `/api/workspaces/${personal.id}/sync`, { mutations:[task('t1')] })).statusCode, 200);
    await post(alice.token, '/api/preferences', { language:'en' });
    assert.equal((await get(alice.token, '/api/auth/delete')).json().needsPassword, true);
    // A wrong or missing password refuses, with 403 (not 401, which would sign the app out).
    assert.equal((await post(alice.token, '/api/auth/delete', { password:'wrong-password-1' })).statusCode, 403);
    assert.equal((await post(alice.token, '/api/auth/delete', {})).statusCode, 403);
    assert.equal((await get(alice.token, '/api/auth/me')).statusCode, 200);
    assert.equal((await post(alice.token, '/api/auth/delete', { password:'correct-horse-123' })).statusCode, 200);
    // Signed out everywhere, cannot sign in, and the email is free to register again.
    assert.equal((await get(alice.token, '/api/auth/me')).statusCode, 401);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/login', payload:{ email:'alice@example.test', password:'correct-horse-123' } })).statusCode, 401);
    for (const [table, column] of [['users','id'],['sessions','user_id'],['members','user_id'],['preferences','user_id'],['workspaces','owner_id']])
      assert.equal((await db.get<{ n:number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column}=?`, alice.user.id))!.n, 0, table);
    assert.equal((await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM records WHERE workspace_id=?', personal.id))!.n, 0);
    // Someone else's account is untouched.
    assert.equal((await get(bob.token, '/api/auth/me')).statusCode, 200);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email:'alice@example.test', name:'New Alice', password:'correct-horse-123' } })).statusCode, 201);
  } finally { await api.close(); }
});

test('a team with other people goes to its admin with its tasks; a team with nobody else is deleted', async () => {
  const { api, db, register, post, get } = await setup();
  try {
    const owner = await register('owner@example.test'), member = await register('member@example.test'), admin = await register('admin@example.test');
    await setPlan(db, 'owner@example.test', 'team');
    const team = (await post(owner.token, '/api/workspaces', { name:'Ops' })).json<Workspace>();
    const alone = (await post(owner.token, '/api/workspaces', { name:'Solo' })).json<Workspace>();
    for (const [who, role] of [[member, 'member'], [admin, 'admin']] as const) {
      const { code } = (await post(owner.token, `/api/workspaces/${team.id}/invitations`, { role })).json<{ code:string }>();
      assert.equal((await post(who.token, '/api/invitations/join', { code })).statusCode, 200);
    }
    await post(owner.token, `/api/workspaces/${team.id}/sync`, { mutations:[task('owners-task')] });
    await post(owner.token, `/api/workspaces/${alone.id}/sync`, { mutations:[task('solo-task')] });
    assert.equal((await post(owner.token, '/api/auth/delete', { password:'correct-horse-123' })).statusCode, 200);
    // The admin (not the member who joined first) now owns the team, and its task stays, editable by members.
    const members = (await get(admin.token, `/api/workspaces/${team.id}/members`)).json<{ id:string; role:string }[]>();
    assert.deepEqual(members.map(m => [m.id, m.role]).sort(), [[admin.user.id, 'owner'], [member.user.id, 'member']].sort());
    assert.equal((await db.get<{ owner_id:string }>('SELECT owner_id FROM workspaces WHERE id=?', team.id))!.owner_id, admin.user.id);
    const edit = await post(member.token, `/api/workspaces/${team.id}/sync`, { mutations:[{ ...task('owners-task', { title:'renamed' }), expectedVersion:1 }] });
    assert.deepEqual([edit.json().rejected, edit.json().conflicts], [[], []]);
    assert.equal((await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM workspaces WHERE id=?', alone.id))!.n, 0);
    assert.equal((await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM records WHERE workspace_id=?', alone.id))!.n, 0);
  } finally { await api.close(); }
});

test('an account made with Google confirms deletion by typing its email', async () => {
  const { api, db, register, post, get } = await setup();
  try {
    const social = await register('social@example.test');
    // What a Google sign-up stores: a random hash no password matches, and the linked identity.
    await db.batch([["UPDATE users SET password='pbkdf2$1$' || lower(hex(randomblob(48))) WHERE id=?", social.user.id], ['INSERT INTO oauth_identities VALUES (?,?,?)', 'google', 'sub-1', social.user.id]]);
    assert.equal((await get(social.token, '/api/auth/delete')).json().needsPassword, false);
    assert.equal((await post(social.token, '/api/auth/delete', { email:'someone@example.test' })).statusCode, 403);
    assert.equal((await post(social.token, '/api/auth/delete', { email:' Social@Example.test ' })).statusCode, 200);
    assert.equal((await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM oauth_identities WHERE user_id=?', social.user.id))!.n, 0);
  } finally { await api.close(); }
});
