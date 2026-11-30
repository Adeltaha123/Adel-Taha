import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiDatabase, createApi } from '../server/node.js';
import { setPlan } from '../server/plans.js';
import { FREE_AI_PER_MONTH, monthKey } from '../shared/plans.js';

type Reply = { status:number; body:unknown };
const answer = (text:unknown, status = 'completed'):Reply => ({ status:200, body:{ status, output:[{ type:'message', content:[{ type:'output_text', text:JSON.stringify(text) }] }], usage:{ input_tokens:7, output_tokens:3 } } });
const chat = { message:'Plan my day', language:'en', today:'2026-11-23', tasks:[], history:[] };

// An API whose "OpenAI" answers with `next()` after a short delay, so requests overlap like real ones.
async function setup(next:() => Reply) {
  const fetch = (async () => { await new Promise(r => setTimeout(r, 20)); const reply = next(); return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status:reply.status }); }) as typeof globalThis.fetch;
  const api = await createApi({ databasePath:':memory:', rateLimit:false, assistant:{ key:'test-placeholder', fetch } });
  const db = apiDatabase(api);
  const register = async (email:string) => (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email, name:email.split('@')[0], password:'long-password-123' } })).json<{ token:string; user:{ id:string } }>();
  const used = async (userId:string) => (await db.get<{ count:number }>('SELECT count FROM ai_usage WHERE user_id=? AND month=?', userId, monthKey(new Date())))?.count ?? 0;
  const events = async (userId:string) => (await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM ai_events WHERE user_id=?', userId))!.n;
  const send = (token:string, payload:object = chat) => api.inject({ method:'POST', url:'/api/assistant/chat', headers:{ authorization:`Bearer ${token}` }, payload });
  return { api, db, register, used, events, send };
}

test('a burst of requests at the end of the free allowance gets exactly the requests that are left', async () => {
  const { api, db, register, used, send } = await setup(() => answer({ reply:'Sure.', actions:[] }));
  try {
    const me = await register('burst@example.test');
    await db.run('INSERT INTO ai_usage (user_id,month,count) VALUES (?,?,?)', me.user.id, monthKey(new Date()), FREE_AI_PER_MONTH - 1);
    const results = await Promise.all(Array.from({ length:5 }, () => send(me.token)));
    assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 402, 402, 402, 402]);
    assert.equal(await used(me.user.id), FREE_AI_PER_MONTH);
    assert.equal(results.find(r => r.statusCode === 402)!.json().code, 'ai_limit');
  } finally { await api.close(); }
});

test('a request counts when OpenAI handled it, and is given back when OpenAI never did', async () => {
  let next:Reply = { status:503, body:{ error:'busy' } };
  const { api, register, used, events, send } = await setup(() => next);
  try {
    const me = await register('fair@example.test');
    // OpenAI unavailable: nothing was charged, so nothing is used up.
    assert.equal((await send(me.token)).statusCode, 502);
    assert.equal(await used(me.user.id), 0);
    // A request that is invalid before reaching OpenAI is not counted either.
    assert.equal((await send(me.token, { ...chat, history:[{ role:'user', content:'x'.repeat(4000) },{ role:'assistant', content:'x'.repeat(4000) },{ role:'user', content:'x'.repeat(4000) },{ role:'assistant', content:'x'.repeat(4000) },{ role:'user', content:'x'.repeat(1000) }] })).statusCode, 400);
    assert.equal(await used(me.user.id), 0);
    // OpenAI answered, but the answer was cut off: it was charged, so it counts and its tokens are kept for the admin.
    next = answer({ reply:'…' }, 'incomplete');
    assert.equal((await send(me.token)).statusCode, 502);
    assert.equal(await used(me.user.id), 1);
    assert.equal(await events(me.user.id), 1);
    // An answer that breaks the rules (two tasks when one was dictated) also counts.
    next = answer({ reply:'Two.', actions:[1, 2].map(i => ({ type:'add_task', title:`Task ${i}`, due:null, time:null, targetId:null, priority:2 })) });
    assert.equal((await send(me.token, { ...chat, intent:'task' })).statusCode, 502);
    assert.equal(await used(me.user.id), 2);
    // An answer OpenAI sent but that could not be read was still charged, so it counts too.
    next = { status:200, body:'<html>not json</html>' };
    assert.equal((await send(me.token)).statusCode, 502);
    assert.equal(await used(me.user.id), 3);
    // And a good answer counts once.
    next = answer({ reply:'Sure.', actions:[] });
    assert.equal((await send(me.token)).statusCode, 200);
    assert.equal(await used(me.user.id), 4);
  } finally { await api.close(); }
});

test('AI used on a paid plan does not count against the free allowance after the plan ends', async () => {
  const { api, db, register, send } = await setup(() => answer({ reply:'Sure.', actions:[] }));
  try {
    const me = await register('lapsed@example.test');
    await setPlan(db, 'lapsed@example.test', 'personal');
    for (let i = 0; i < 5; i++) assert.equal((await send(me.token)).statusCode, 200);
    await setPlan(db, 'lapsed@example.test', 'free');
    const plan = (await api.inject({ url:'/api/plan', headers:{ authorization:`Bearer ${me.token}` } })).json();
    assert.equal(plan.aiUsed, 0); // The 5 paid requests are not part of the free 60 …
    await db.run('UPDATE ai_usage SET count=count+? WHERE user_id=?', FREE_AI_PER_MONTH - 1, me.user.id);
    assert.equal((await send(me.token)).statusCode, 200); // … so after 59 free ones, the 60th still works …
    assert.equal((await send(me.token)).statusCode, 402); // … and the 61st is refused.
  } finally { await api.close(); }
});

test('a Team plan covers 10 people in total across all of its owner\'s teams', async () => {
  const { api, db, register } = await setup(() => answer({ reply:'ok', actions:[] }));
  try {
    const owner = await register('owner@example.test');
    await setPlan(db, 'owner@example.test', 'team');
    const as = (token:string) => ({ authorization:`Bearer ${token}` });
    const team = async (name:string) => (await api.inject({ method:'POST', url:'/api/workspaces', headers:as(owner.token), payload:{ name } })).json<{ id:string }>().id;
    const invite = async (workspace:string) => (await api.inject({ method:'POST', url:`/api/workspaces/${workspace}/invitations`, headers:as(owner.token), payload:{} })).json<{ code:string }>().code;
    const join = (token:string, code:string) => api.inject({ method:'POST', url:'/api/invitations/join', headers:as(token), payload:{ code } });
    const sales = await team('Sales'), support = await team('Support');
    // The owner plus 5 people in Sales and 4 in Support: 10 people, the whole plan.
    const people = await Promise.all(Array.from({ length:9 }, (_, i) => register(`p${i}@example.test`)));
    for (const [i, person] of people.entries()) assert.equal((await join(person.token, await invite(i < 5 ? sales : support))).statusCode, 200);
    // An eleventh person is refused, and the invitation is not used up by the refusal.
    const extra = await register('extra@example.test'), code = await invite(support);
    const refused = await join(extra.token, code);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().code, 'plan_seats');
    // Someone already covered can join another of the owner's teams: they take no new place.
    assert.equal((await join(people[0]!.token, await invite(support))).statusCode, 200);
    // Once someone leaves every team, there is room again and the same invitation works.
    for (const workspace of [sales, support]) await api.inject({ method:'POST', url:`/api/workspaces/${workspace}/members/${people[1]!.user.id}/remove`, headers:as(people[1]!.token), payload:{} });
    assert.equal((await join(extra.token, code)).statusCode, 200);
    // Someone already in the team does not use up an invitation by redeeming it.
    const spare = await invite(sales);
    assert.equal((await join(people[0]!.token, spare)).statusCode, 200);
    // Two people joining at the same moment with the last seat free: only one gets it.
    for (const workspace of [sales, support]) await api.inject({ method:'POST', url:`/api/workspaces/${workspace}/members/${people[2]!.user.id}/remove`, headers:as(people[2]!.token), payload:{} });
    const [a, b] = await Promise.all([register('racer-a@example.test'), register('racer-b@example.test')]);
    const raced = await Promise.all([join(a.token, await invite(support)), join(b.token, spare)]);
    assert.deepEqual(raced.map(r => r.statusCode).sort(), [200, 403]);
    // When the owner's plan lapses, a code made before that stops working, and no new one can be made.
    for (const workspace of [sales, support]) await api.inject({ method:'POST', url:`/api/workspaces/${workspace}/members/${people[3]!.user.id}/remove`, headers:as(people[3]!.token), payload:{} });
    const madeBefore = await invite(sales);
    await setPlan(db, 'owner@example.test', 'free');
    const late = await register('late@example.test');
    const lapsed = await join(late.token, madeBefore);
    assert.equal(lapsed.statusCode, 402);
    assert.equal(lapsed.json().code, 'team_plan');
    assert.equal((await api.inject({ method:'POST', url:`/api/workspaces/${sales}/invitations`, headers:as(owner.token), payload:{} })).statusCode, 402);
  } finally { await api.close(); }
});
