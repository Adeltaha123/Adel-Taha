import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Task } from '../shared/domain.js';
import { monthDays, startOfWeek, tasksByDay, weekDays } from '../shared/calendar.js';
import { isReviewDay, weeklyReview } from '../shared/review.js';
import { makeBackup, readBackup, restoreBackup } from '../shared/backup.js';
import { apiDatabase, createApi } from '../server/node.js';
import { setPlan } from '../server/plans.js';
import type { User, Workspace } from '../shared/api.js';

const task = (id:string, extra:Partial<Task> = {}):Task => ({ id, kind:'task', title:id, q:2, done:false, items:[], ...extra });

test('calendar: weeks start on Sunday in Arabic and Monday in English, and months fill whole weeks', () => {
  // November 2026 starts on a Sunday.
  const ar = monthDays(2026, 10, 'ar'), en = monthDays(2026, 10, 'en');
  assert.equal(ar[0], '2026-11-01'); assert.equal(ar.length, 35);
  assert.equal(en[0], '2026-10-26'); assert.equal(en.at(-1), '2026-12-06'); assert.equal(en.length % 7, 0);
  assert.equal(startOfWeek('2026-11-24', 'ar'), '2026-11-22');
  assert.deepEqual(weekDays('2026-11-24', 'en').slice(0, 2), ['2026-11-23', '2026-11-24']);
});

test('calendar: repeating tasks show on their coming dates, once per series, from its latest task', () => {
  const monthly = task('m', { due:'2026-10-31', repeat:{ kind:'monthly', day:31 } });
  const byMonth = tasksByDay([monthly], '2026-11-01', '2026-12-31');
  assert.deepEqual([...byMonth.keys()], ['2026-11-30', '2026-12-31']); // The 31st falls back to the 30th, then returns.
  const weekly = task('w', { due:'2026-11-02', repeat:{ kind:'weekly', days:[1] } });
  const real = task('w-2026-11-16', { series:'w', due:'2026-11-16', repeat:{ kind:'weekly', days:[1] } });
  const byDay = tasksByDay([weekly, real, task('plain', { due:'2026-11-05' }), task('old', { due:'2026-10-01' })], '2026-11-01', '2026-11-30');
  const on = (day:string) => (byDay.get(day) ?? []).map(i => `${i.task.id}${i.projected ? '*' : ''}`);
  assert.deepEqual(on('2026-11-02'), ['w']);
  assert.deepEqual(on('2026-11-09'), []); // The series has moved on past it.
  assert.deepEqual(on('2026-11-16'), ['w-2026-11-16']);
  assert.deepEqual(on('2026-11-23'), ['w-2026-11-16*']);
  assert.deepEqual(on('2026-11-30'), ['w-2026-11-16*']);
  assert.deepEqual(on('2026-11-05'), ['plain']);
  assert.equal(byDay.has('2026-10-01'), false);
});

test('weekly review: done last week, what slipped, what is ahead, and where to start', () => {
  const now = Date.parse('2026-11-22T08:00:00Z');
  const review = weeklyReview([task('Report', { done:true, doneAt:now - 2 * 86_400_000 }), task('Old done', { done:true, doneAt:now - 20 * 86_400_000 }),
    task('Call', { due:'2026-11-18', q:1 }), task('Ancient', { due:'2026-09-01' }), task('Mon A', { due:'2026-11-23' }), task('Mon B', { due:'2026-11-23', time:'09:00' }), task('Later', { due:'2026-12-20' })], '2026-11-22', 'en', now);
  assert.deepEqual([review.done, review.slipped, review.upcoming], [1, 2, 2]);
  assert.deepEqual(review.lines, ['✅ 1 task done last week', '⚠️ 2 tasks slipped past their dates: give them new ones or drop them', '📅 2 tasks in the coming 7 days', '📈 Busiest day: Monday (2)', '⭐ Start with “Call”']);
  assert.equal(weeklyReview([], '2026-11-22', 'ar', now).lines[0], '✅ مفيش مهام اتقفلت الأسبوع اللي فات — الأسبوع ده فرصة جديدة');
  assert.equal(isReviewDay('2026-11-22'), true); assert.equal(isReviewDay('2026-11-23'), false);
});

test('backups: a file round-trips, restoring adds what is missing and replaces only with newer copies', () => {
  const records = { a:{ id:'a', kind:'task', title:'A', updated:10 }, n:{ id:'n', kind:'note', type:'note', text:'hi' }, pin:{ id:'pin', kind:'lock' } };
  const file = JSON.stringify(makeBackup(records, 'Personal', new Date('2026-11-24T10:00:00Z')));
  const backup = readBackup(file);
  assert.deepEqual(backup.items.map(i => i.id).sort(), ['a', 'n']); // Device security settings are never in it.
  const here = { a:{ id:'a', kind:'task', title:'A newer', updated:20 }, n:{ id:'n', kind:'note', type:'note', text:'old', updated:1 } };
  const restored = restoreBackup(here, { ...backup, items:[...backup.items.map(i => i.id === 'n' ? { ...i, text:'from backup', updated:5 } : i), { id:'new', kind:'habit', name:'Walk', log:{} }] });
  assert.deepEqual([restored.added, restored.updated], [1, 1]);
  assert.equal(restored.records.a!.title, 'A newer'); // Not replaced by an older copy.
  assert.equal(restored.records.n!.text, 'from backup');
  assert.throws(() => readBackup('{"hello":1}'), /not a My PA backup/);
  assert.throws(() => readBackup(JSON.stringify({ ...JSON.parse(file), version:2 }), true), /إصدار أحدث/);
});

test('attachments: sent and read back in pieces, only by the workspace\'s members, within the room each workspace has', async () => {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  const as = (token:string) => ({ authorization:`Bearer ${token}` });
  const register = async (email:string) => (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email, name:email.split('@')[0], password:'correct-horse-123' } })).json<{ token:string; user:User }>();
  const post = (token:string, url:string, payload:unknown) => api.inject({ method:'POST', url, headers:as(token), payload });
  const get = (token:string, url:string) => api.inject({ url, headers:as(token) });
  try {
    const alice = await register('alice@example.test'), bob = await register('bob@example.test');
    const personal = (await get(alice.token, '/api/workspaces')).json<Workspace[]>()[0]!.id, base = `/api/workspaces/${personal}/files`;
    // A 700 KB file: two pieces.
    const bytes = Buffer.alloc(700 * 1024, 7), base64 = bytes.toString('base64');
    const start = await post(alice.token, base, { name:'photo.jpg', type:'image/jpeg', size:bytes.length });
    assert.equal(start.statusCode, 201, start.body);
    const { id, chunks, chunkSize } = start.json<{ id:string; chunks:number; chunkSize:number }>();
    assert.equal(chunks, 2);
    assert.equal((await get(alice.token, `${base}/${id}`)).statusCode, 404); // Not readable until whole.
    assert.equal((await post(bob.token, `${base}/${id}/chunks/0`, { data:base64.slice(0, chunkSize) })).statusCode, 404); // Not his workspace.
    assert.equal((await post(alice.token, `${base}/${id}/chunks/0`, { data:'not base64!' })).statusCode, 400);
    assert.equal((await post(alice.token, `${base}/${id}/chunks/0`, { data:base64.slice(0, chunkSize) })).json().complete, false);
    assert.equal((await post(alice.token, `${base}/${id}/chunks/1`, { data:base64.slice(chunkSize) })).json().complete, true);
    const meta = (await get(alice.token, `${base}/${id}`)).json();
    assert.deepEqual([meta.name, meta.type, meta.size, meta.chunks], ['photo.jpg', 'image/jpeg', bytes.length, 2]);
    const back = (await get(alice.token, `${base}/${id}/chunks/0`)).json().data + (await get(alice.token, `${base}/${id}/chunks/1`)).json().data;
    assert.equal(back, base64);
    assert.equal((await get(bob.token, `${base}/${id}`)).statusCode, 404);
    // Too big for one file, or for the room left (25 MB per workspace by default).
    assert.equal((await post(alice.token, base, { name:'big.bin', type:'', size:6 * 1024 * 1024 })).statusCode, 400);
    for (let i = 0; i < 4; i++) assert.equal((await post(alice.token, base, { name:`f${i}`, type:'', size:5 * 1024 * 1024 })).statusCode, 201);
    assert.equal((await post(alice.token, base, { name:'one-too-many', type:'', size:5 * 1024 * 1024 })).statusCode, 413);
    assert.deepEqual((await get(alice.token, base)).json().quota, 25 * 1024 * 1024);
    // Removing it frees its room and makes it unreadable.
    assert.equal((await post(alice.token, `${base}/${id}/delete`, {})).statusCode, 200);
    assert.equal((await get(alice.token, `${base}/${id}`)).statusCode, 404);
    // Viewers of a team can read but not add.
    await setPlan(apiDatabase(api), 'alice@example.test', 'team');
    const team = (await post(alice.token, '/api/workspaces', { name:'Ops' })).json<Workspace>().id;
    const { code } = (await post(alice.token, `/api/workspaces/${team}/invitations`, { role:'viewer' })).json();
    await post(bob.token, '/api/invitations/join', { code });
    assert.equal((await post(bob.token, `/api/workspaces/${team}/files`, { name:'x', type:'', size:10 })).statusCode, 403);
    // Deleting the account removes the files of the workspaces deleted with it.
    await post(alice.token, '/api/auth/delete', { password:'correct-horse-123' });
    assert.equal((await apiDatabase(api).get<{ n:number }>('SELECT COUNT(*) AS n FROM files WHERE workspace_id=?', personal))!.n, 0);
  } finally { await api.close(); }
});

test('tasks keep their board status and attachments when synced; comments must be well formed', async () => {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  try {
    const me = (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email:'me@example.test', name:'Me', password:'correct-horse-123' } })).json<{ token:string; user:User }>();
    const headers = { authorization:`Bearer ${me.token}` };
    const personal = (await api.inject({ url:'/api/workspaces', headers })).json<Workspace[]>()[0]!.id;
    const sync = (mutations:unknown[]) => api.inject({ method:'POST', url:`/api/workspaces/${personal}/sync`, headers, payload:{ mutations } });
    const files = [{ id:'abcdefghijklmnop', name:'a.pdf', type:'application/pdf', size:10 }];
    const r = await sync([{ id:'t', expectedVersion:0, data:{ ...task('t'), status:'doing', files } },
      { id:'bad', expectedVersion:0, data:{ ...task('bad'), status:'blocked' } },
      { id:'c', expectedVersion:0, data:{ id:'c', kind:'comment', taskId:'t', text:'  ', by:me.user.id, name:'Me' } }]);
    assert.deepEqual(r.json().invalid.map((i:{ id:string }) => i.id).sort(), ['bad', 'c']);
    const stored = r.json().records.find((x:{ id:string }) => x.id === 't').data;
    assert.equal(stored.status, 'doing'); assert.deepEqual(stored.files, files);
  } finally { await api.close(); }
});
