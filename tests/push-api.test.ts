import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiDatabase, createApi } from '../server/node.js';
import { setPlan } from '../server/plans.js';
import { sendBriefings } from '../server/briefings.js';
import { monthKey } from '../shared/plans.js';
import { browserDecrypt, browserKeys, vapidKeys } from './push-helpers.js';

type Sent = { url:string; body:unknown; headers:Record<string,string> };
// An API whose push services and OpenAI are fakes that record what was sent.
async function setup() {
  const vapid = await vapidKeys(), sent:Sent[] = [];
  const state = { pushStatus:201, ai:(() => new Response(JSON.stringify({ output:[{ type:'message', content:[{ type:'output_text', text:'يوم حلو: ابدأ بالعرض، وبعدين كلم أحمد 💪' }] }], usage:{ input_tokens:50, output_tokens:20 } }))) as () => Response };
  const fetch = (async (input:string|URL, init?:RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.openai.com')) return state.ai();
    const headers:Record<string,string> = {}; new Headers(init?.headers).forEach((value, name) => { headers[name] = value; });
    sent.push({ url, body:init?.body, headers });
    if (url.startsWith('https://exp.host')) return new Response(JSON.stringify({ data:[{ status:'ok' }] }));
    return new Response(null, { status:state.pushStatus });
  }) as typeof globalThis.fetch;
  const api = await createApi({ databasePath:':memory:', rateLimit:false, push:{ vapid, fetch } });
  const register = async (email:string) => (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email, name:email.split('@')[0], password:'long-password-123' } })).json<{ token:string; user:{ id:string } }>();
  const as = (token:string) => ({ authorization:`Bearer ${token}` });
  // A browser for this person, subscribed through the API.
  const browser = async (token:string, language:'en'|'ar' = 'ar', tz = 'Africa/Cairo') => {
    const keys = await browserKeys(), endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
    const r = await api.inject({ method:'POST', url:'/api/push/subscribe', headers:as(token), payload:{ kind:'web', endpoint, keys:{ p256dh:keys.p256dh, auth:keys.auth }, language, tz } });
    assert.equal(r.statusCode, 200, r.body);
    return { keys, endpoint };
  };
  // What a browser received (waits briefly for pushes sent after the response).
  const received = async (device:{ keys:Awaited<ReturnType<typeof browserKeys>>; endpoint:string }, count:number) => {
    for (let i = 0; i < 50 && sent.filter(s => s.url === device.endpoint).length < count; i++) await new Promise(r => setTimeout(r, 10));
    return Promise.all(sent.filter(s => s.url === device.endpoint).map(async s => JSON.parse(await browserDecrypt(s.body as Uint8Array, device.keys)) as { title:string; body:string }));
  };
  return { api, db:apiDatabase(api), vapid, sent, state, fetch, register, as, browser, received };
}

test('team events reach the person concerned, never the one who made the change', async () => {
  const { api, db, register, as, browser, received } = await setup();
  try {
    const alice = await register('alice@example.test'), bob = await register('bob@example.test');
    await setPlan(db, 'alice@example.test', 'team');
    const team = (await api.inject({ method:'POST', url:'/api/workspaces', headers:as(alice.token), payload:{ name:'Sales' } })).json<{ id:string }>().id;
    const alicePhone = await browser(alice.token, 'ar'), bobLaptop = await browser(bob.token, 'en');
    // Bob joins: Alice (the owner) is told.
    const { code } = (await api.inject({ method:'POST', url:`/api/workspaces/${team}/invitations`, headers:as(alice.token), payload:{} })).json();
    await api.inject({ method:'POST', url:'/api/invitations/join', headers:as(bob.token), payload:{ code } });
    assert.deepEqual(await received(alicePhone, 1), [{ title:'👋 عضو جديد', body:'bob انضم لفريق «Sales»', tag:'joined' }]);
    const sync = (token:string, mutations:unknown[]) => api.inject({ method:'POST', url:`/api/workspaces/${team}/sync`, headers:as(token), payload:{ mutations } });
    const task = { id:'t1', kind:'task', title:'Send the offer', q:1, done:false, items:[], assigneeId:bob.user.id };
    // Alice assigns a task to Bob: Bob is told, in his language; Alice is not.
    await sync(alice.token, [{ id:'t1', expectedVersion:0, data:task }]);
    assert.deepEqual(await received(bobLaptop, 1), [{ title:'📌 New task for you', body:'alice assigned you “Send the offer” in Sales', tag:'task-Send the offer' }]);
    // A task Alice assigns to herself tells no one.
    await sync(alice.token, [{ id:'t2', expectedVersion:0, data:{ ...task, id:'t2', title:'Mine', assigneeId:alice.user.id } }]);
    // Bob completes the task Alice assigned: Alice is told.
    await sync(bob.token, [{ id:'t1', expectedVersion:1, data:{ ...task, done:true } }]);
    assert.deepEqual((await received(alicePhone, 2))[1], { title:'✅ اتعملت', body:'bob خلّص «Send the offer»', tag:'done-Send the offer' });
    // Nothing else was sent: Bob got only his one task, Alice only the join and the completion.
    await new Promise(r => setTimeout(r, 50));
    assert.equal((await received(bobLaptop, 1)).length, 1);
    assert.equal((await received(alicePhone, 2)).length, 2);
    // A personal workspace never sends anything.
    const personal = (await api.inject({ url:'/api/workspaces', headers:as(alice.token) })).json<{ id:string; personal:boolean }[]>().find(w => w.personal)!.id;
    await api.inject({ method:'POST', url:`/api/workspaces/${personal}/sync`, headers:as(alice.token), payload:{ mutations:[{ id:'p1', expectedVersion:0, data:{ ...task, id:'p1', assigneeId:undefined } }] } });
    await new Promise(r => setTimeout(r, 50));
    assert.equal((await received(alicePhone, 2)).length, 2);
  } finally { await api.close(); }
});

test('a comment tells the task\'s assignee and creator, and is always in the commenter\'s own name', async () => {
  const { api, db, register, as, browser, received } = await setup();
  try {
    const alice = await register('alice@example.test'), bob = await register('bob@example.test');
    await setPlan(db, 'alice@example.test', 'team');
    const team = (await api.inject({ method:'POST', url:'/api/workspaces', headers:as(alice.token), payload:{ name:'Sales' } })).json<{ id:string }>().id;
    const { code } = (await api.inject({ method:'POST', url:`/api/workspaces/${team}/invitations`, headers:as(alice.token), payload:{} })).json();
    await api.inject({ method:'POST', url:'/api/invitations/join', headers:as(bob.token), payload:{ code } });
    const sync = (token:string, mutations:unknown[]) => api.inject({ method:'POST', url:`/api/workspaces/${team}/sync`, headers:as(token), payload:{ mutations } });
    await sync(alice.token, [{ id:'t1', expectedVersion:0, data:{ id:'t1', kind:'task', title:'Send the offer', q:1, done:false, items:[], assigneeId:bob.user.id } }]);
    const alicePhone = await browser(alice.token, 'en'), bobLaptop = await browser(bob.token, 'ar');
    // Bob comments: Alice (who made the task) is told; Bob is not.
    const comment = { id:'c1', kind:'comment', taskId:'t1', text:'Sent it, waiting for their reply', by:bob.user.id, name:'bob', created:1 };
    const r = await sync(bob.token, [{ id:'c1', expectedVersion:0, data:comment }]);
    assert.deepEqual(r.json().rejected, []);
    assert.deepEqual(await received(alicePhone, 1), [{ title:'💬 bob commented', body:'On “Send the offer”: Sent it, waiting for their reply', tag:'comment-t1' }]);
    // Alice replies: Bob (the assignee) is told, in Arabic.
    await sync(alice.token, [{ id:'c2', expectedVersion:0, data:{ ...comment, id:'c2', text:'تمام', by:alice.user.id, name:'alice' } }]);
    assert.deepEqual(await received(bobLaptop, 1), [{ title:'💬 alice علّق', body:'على «Send the offer»: تمام', tag:'comment-t1' }]);
    // A comment in someone else's name is refused.
    assert.deepEqual((await sync(bob.token, [{ id:'c3', expectedVersion:0, data:{ ...comment, id:'c3', by:alice.user.id } }])).json().rejected, ['c3']);
  } finally { await api.close(); }
});

test('on Sundays the weekly review goes out too, once, and can be turned off', async () => {
  const { api, db, vapid, fetch, state, register, as, browser, received } = await setup();
  try {
    const me = await register('sara@example.test'), phone = await browser(me.token, 'en', 'Africa/Cairo');
    const personal = (await api.inject({ url:'/api/workspaces', headers:as(me.token) })).json<{ id:string; personal:boolean }[]>().find(w => w.personal)!.id;
    const task = (title:string, extra:object) => { const id = title.replace(/ /g, '-'); return { id, expectedVersion:0, data:{ id, kind:'task', title, q:2, done:false, items:[], ...extra } }; };
    const saved = await api.inject({ method:'POST', url:`/api/workspaces/${personal}/sync`, headers:as(me.token), payload:{ mutations:[
      task('Finished report', { done:true, doneAt:Date.parse('2026-11-19T10:00:00Z') }), task('Slipped call', { due:'2026-11-18' }), task('Today meeting', { due:'2026-11-22', time:'11:00' }) ] } });
    assert.equal(saved.statusCode, 200, saved.body);
    state.ai = () => new Response('busy', { status:503 }); // The fixed texts, to check what they say.
    const run = (iso:string) => sendBriefings(db, { push:{ vapid, fetch }, fetch, key:'test-key', model:'test-model', now:Date.parse(iso) });
    // Sunday 22 November, 08:05 in Cairo: the briefing and the review.
    assert.equal(await run('2026-11-22T06:05:00Z'), 1);
    const [briefing, review] = await received(phone, 2);
    assert.equal((briefing as { tag?:string }).tag, 'briefing');
    assert.deepEqual(review, { title:'🗓️ Your weekly review', body:'✅ 1 task done last week\n⚠️ 1 task slipped past its date: give it a new one or drop it\n📅 1 task in the coming 7 days\n⭐ Start with “Slipped call”', url:'/', tag:'review' });
    assert.equal(await run('2026-11-22T06:30:00Z'), 0); // Once.
    // Monday: only the briefing. The next Sunday with the review turned off: only the briefing.
    await run('2026-11-23T06:05:00Z');
    await api.inject({ method:'POST', url:'/api/preferences', headers:as(me.token), payload:{ briefing:{ on:true, time:'08:00', review:false } } });
    await run('2026-11-29T06:05:00Z');
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual((await received(phone, 4)).map(m => (m as { tag?:string }).tag), ['briefing', 'review', 'briefing', 'briefing']);
  } finally { await api.close(); }
});

test('subscribing is checked, the test button works, phones go through Expo, and gone subscriptions are removed', async () => {
  const { api, db, sent, state, register, as, browser, received } = await setup();
  try {
    const me = await register('me@example.test'), keys = await browserKeys();
    const subscribe = (payload:object) => api.inject({ method:'POST', url:'/api/push/subscribe', headers:as(me.token), payload:{ language:'en', tz:'Africa/Cairo', ...payload } });
    for (const bad of [
      { kind:'web', endpoint:'http://fcm.googleapis.com/x', keys }, { kind:'web', endpoint:'https://evil.example/x', keys },
      { kind:'web', endpoint:'https://fcm.googleapis.com/x', keys:{ p256dh:'short', auth:keys.auth } }, { kind:'expo', token:'https://exp.host/x' },
    ]) assert.equal((await subscribe(bad)).statusCode, 400, JSON.stringify(bad));
    assert.equal((await subscribe({ kind:'web', endpoint:'https://fcm.googleapis.com/x', keys:{ p256dh:keys.p256dh, auth:keys.auth }, tz:'Mars/Olympus' })).statusCode, 400);
    assert.equal((await api.inject({ url:'/api/push/key' })).json().key.length, 87); // The VAPID public key for the browser.
    const laptop = await browser(me.token, 'en');
    // The test button reaches this browser, signed with VAPID.
    assert.deepEqual((await api.inject({ method:'POST', url:'/api/push/test', headers:as(me.token), payload:{} })).json(), { sent:1, failed:0 });
    assert.deepEqual(await received(laptop, 1), [{ title:'My PA 🔔', body:'Notifications are working on this device.', tag:'test' }]);
    assert.match(sent.at(-1)!.headers.authorization!, /^vapid t=.+, k=.+$/);
    assert.equal(sent.at(-1)!.headers['content-encoding'], 'aes128gcm');
    // A phone (Expo push token) is sent to through Expo's push service.
    assert.equal((await subscribe({ kind:'expo', token:'ExponentPushToken[abcdefghijklmnop]' })).statusCode, 200);
    await api.inject({ method:'POST', url:'/api/push/test', headers:as(me.token), payload:{} });
    const expo = sent.find(s => s.url.startsWith('https://exp.host'))!;
    assert.equal(JSON.parse(String(expo.body))[0].to, 'ExponentPushToken[abcdefghijklmnop]');
    // The push service says this browser's subscription is gone: it is removed.
    state.pushStatus = 410;
    await api.inject({ method:'POST', url:'/api/push/test', headers:as(me.token), payload:{} });
    assert.deepEqual((await db.all<{ kind:string }>('SELECT kind FROM push_subscriptions')).map(r => r.kind), ['expo']);
    // Unsubscribing removes a device.
    await api.inject({ method:'POST', url:'/api/push/unsubscribe', headers:as(me.token), payload:{ endpoint:'ExponentPushToken[abcdefghijklmnop]' } });
    assert.equal((await db.all('SELECT 1 FROM push_subscriptions')).length, 0);
  } finally { await api.close(); }
});

test('the AI morning briefing goes out at the person\'s time in their time zone, once a day', async () => {
  const { api, db, vapid, fetch, state, register, as, browser, received } = await setup();
  try {
    const me = await register('sara@example.test'), phone = await browser(me.token, 'ar', 'Africa/Cairo');
    const personal = (await api.inject({ url:'/api/workspaces', headers:as(me.token) })).json<{ id:string; personal:boolean }[]>().find(w => w.personal)!.id;
    await api.inject({ method:'POST', url:`/api/workspaces/${personal}/sync`, headers:as(me.token), payload:{ mutations:[{ id:'a', expectedVersion:0, data:{ id:'a', kind:'task', title:'Send the offer', q:1, done:false, items:[], due:'2026-11-23', time:'10:00' } }] } });
    const run = (iso:string) => sendBriefings(db, { push:{ vapid, fetch }, fetch, key:'test-key', model:'test-model', now:Date.parse(iso) });
    const used = async () => (await db.get<{ count:number }>('SELECT count FROM ai_usage WHERE user_id=? AND month=?', me.user.id, monthKey(new Date('2026-11-23T12:00:00Z'))))?.count ?? 0;
    // 07:50 in Cairo (UTC+2): too early. 08:10: sent, written by the AI, from one AI request.
    assert.equal(await run('2026-11-23T05:50:00Z'), 0);
    assert.equal(await run('2026-11-23T06:10:00Z'), 1);
    assert.deepEqual(await received(phone, 1), [{ title:'صباح الخير يا sara ☀️', body:'يوم حلو: ابدأ بالعرض، وبعدين كلم أحمد 💪', url:'/', tag:'briefing' }]);
    assert.equal(await used(), 1);
    // Once a day: later runs that morning send nothing.
    assert.equal(await run('2026-11-23T06:15:00Z'), 0);
    // The next morning, with the AI unavailable: the fixed summary goes instead, and the request is given back.
    state.ai = () => new Response('busy', { status:503 });
    await api.inject({ method:'POST', url:`/api/workspaces/${personal}/sync`, headers:as(me.token), payload:{ mutations:[{ id:'b', expectedVersion:0, data:{ id:'b', kind:'task', title:'Call Ahmed', q:2, done:false, items:[], due:'2026-11-24', time:'09:00' } }] } });
    assert.equal(await run('2026-11-24T06:05:00Z'), 1);
    const fixed = (await received(phone, 2))[1]!;
    assert.match(fixed.body, /^📋 النهاردة عندك مهمة واحدة\n⏰ أولها الساعة 09:00: «Call Ahmed»/);
    assert.equal(await used(), 1);
    // Turned off in the settings: nothing the day after.
    await api.inject({ method:'POST', url:'/api/preferences', headers:as(me.token), payload:{ briefing:{ on:false, time:'08:00' } } });
    assert.equal(await run('2026-11-25T06:05:00Z'), 0);
    // Moved to 07:00: the window follows the setting.
    await api.inject({ method:'POST', url:'/api/preferences', headers:as(me.token), payload:{ briefing:{ on:true, time:'07:00' } } });
    assert.equal(await run('2026-11-25T05:05:00Z'), 1);
  } finally { await api.close(); }
});
