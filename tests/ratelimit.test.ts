import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import { apiDatabase, createApi } from '../server/node.js';
import { rateLimiter } from '../server/http.js';

test('made-up address headers do not get past the limits on a server without a proxy', async () => {
  const api = await createApi({ databasePath:':memory:' }); // Limits on; addresses from the connection itself.
  try {
    let status = 200;
    // Each request claims a different address; before, each got a fresh limit and none was ever refused.
    for (let i = 0; i < 200 && status !== 429; i++) status = (await api.inject({ url:'/api/health', headers:{ 'x-forwarded-for':`203.0.113.${i % 250}`, 'cf-connecting-ip':`198.51.100.${i % 250}` } })).statusCode;
    assert.equal(status, 429);
  } finally { await api.close(); }
});

test('addresses come only from the source that cannot be forged', async () => {
  const hit = async (source:'cloudflare'|'proxy', headers:Record<string,string>[]) => {
    const app = new Hono(), limit = rateLimiter(true, source);
    app.get('/', limit('t', 1), c => c.text('ok'));
    return Promise.all(headers.map(async h => (await app.request('/', { headers:h })).status));
  };
  // Cloudflare: CF-Connecting-IP (set by Cloudflare) decides; X-Forwarded-For from the caller is ignored.
  assert.deepEqual(await hit('cloudflare', [{ 'cf-connecting-ip':'1.1.1.1', 'x-forwarded-for':'9.9.9.1' }, { 'cf-connecting-ip':'1.1.1.1', 'x-forwarded-for':'9.9.9.2' }, { 'cf-connecting-ip':'2.2.2.2' }]), [200, 429, 200]);
  // Behind your own proxy: the last X-Forwarded-For entry, the one the proxy added; whatever the caller put first is ignored.
  assert.deepEqual(await hit('proxy', [{ 'x-forwarded-for':'6.6.6.1, 10.0.0.1' }, { 'x-forwarded-for':'6.6.6.2, 10.0.0.1' }, { 'x-forwarded-for':'6.6.6.1, 10.0.0.2' }]), [200, 429, 200]);
});

test('signed-in people sharing one address (a mobile carrier) each get their own limit', async () => {
  const api = await createApi({ databasePath:':memory:' });
  try {
    const register = async (email:string) => (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email, name:'P', password:'long-password-123' } })).json<{ token:string }>().token;
    const ann = await register('ann@example.test'), bob = await register('bob@example.test');
    const get = (token:string) => api.inject({ url:'/api/auth/me', headers:{ authorization:`Bearer ${token}` } });
    let status = 200;
    for (let i = 0; i < 200 && status !== 429; i++) status = (await get(ann)).statusCode;
    assert.equal(status, 429); // Ann used up her own limit …
    assert.equal((await get(bob)).statusCode, 200); // … and Bob, on the same address, is not affected.
  } finally { await api.close(); }
});

test('website users (cookie sign-in) get their own limit too, and a made-up token header does not get a fresh one', async () => {
  const api = await createApi({ databasePath:':memory:' });
  try {
    const web = { 'x-mypa-client':'web-cookie' };
    const register = async (email:string) => {
      const r = await api.inject({ method:'POST', url:'/api/auth/register', headers:web, payload:{ email, name:'W', password:'long-password-123' } });
      return /mypa_session=[^;]+/.exec(r.headers['set-cookie']!)![0];
    };
    const ann = await register('webann@example.test'), bob = await register('webbob@example.test');
    let status = 200, i = 0;
    // Each request adds a different junk Authorization header; before, every one counted as a new person.
    for (; i < 400 && status !== 429; i++) status = (await api.inject({ url:'/api/auth/me', headers:{ ...web, cookie:ann, authorization:`Bearer junk${i}` } })).statusCode;
    assert.equal(status, 429);
    assert.ok(i <= 181, `limited after ${i} requests`);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ ...web, cookie:bob } })).statusCode, 200); // Bob, same address, unaffected.
  } finally { await api.close(); }
});

test('guesses sent all at once cannot get past the 10-attempt account lock', async () => {
  const api = await createApi({ databasePath:':memory:', addressSource:'cloudflare' });
  try {
    await api.inject({ method:'POST', url:'/api/auth/register', headers:{ 'cf-connecting-ip':'10.0.0.1' }, payload:{ email:'burst@example.test', name:'B', password:'long-password-123' } });
    const results = await Promise.all(Array.from({ length:30 }, (_, i) => api.inject({ method:'POST', url:'/api/auth/login', headers:{ 'cf-connecting-ip':`198.51.100.${i}` }, payload:{ email:'burst@example.test', password:`wrong-guess-${i}xx` } })));
    const counts = results.reduce((n, r) => ({ ...n, [r.statusCode]:(n[r.statusCode] ?? 0) + 1 }), {} as Record<number, number>);
    assert.deepEqual(counts, { 401:10, 429:20 }); // Only 10 passwords were ever checked.
  } finally { await api.close(); }
});

test('the admin setting a new password lifts the lock at once', async () => {
  const api = await createApi({ databasePath:':memory:', addressSource:'cloudflare' });
  const before = process.env.ADMIN_TOKEN; process.env.ADMIN_TOKEN = 'test-admin-token-0123456789abcdefghijkl';
  try {
    const from = (ip:string) => ({ 'cf-connecting-ip':ip });
    const { user } = (await api.inject({ method:'POST', url:'/api/auth/register', headers:from('10.0.0.1'), payload:{ email:'locked@example.test', name:'L', password:'long-password-123' } })).json();
    for (let i = 0; i < 11; i++) await api.inject({ method:'POST', url:'/api/auth/login', headers:from(`198.51.100.${i}`), payload:{ email:'locked@example.test', password:`wrong-guess-${i}xx` } });
    const login = (password:string) => api.inject({ method:'POST', url:'/api/auth/login', headers:from('203.0.113.9'), payload:{ email:'locked@example.test', password } });
    assert.equal((await login('long-password-123')).statusCode, 429);
    assert.equal((await api.inject({ method:'POST', url:`/api/admin/users/${user.id}`, headers:{ ...from('10.0.0.2'), authorization:`Bearer ${process.env.ADMIN_TOKEN}` }, payload:{ password:'brand-new-password-1' } })).statusCode, 200);
    assert.equal((await login('brand-new-password-1')).statusCode, 200);
  } finally { process.env.ADMIN_TOKEN = before; if (before === undefined) delete process.env.ADMIN_TOKEN; await api.close(); }
});

test('wrong passwords lock that account for 15 minutes, from any address', async () => {
  const api = await createApi({ databasePath:':memory:', addressSource:'cloudflare' });
  try {
    const db = apiDatabase(api), account = { email:'target@example.test', password:'long-password-123' };
    await api.inject({ method:'POST', url:'/api/auth/register', headers:{ 'cf-connecting-ip':'10.0.0.1' }, payload:{ ...account, name:'T' } });
    // Ten guesses, each from a different address (so the per-address limit never applies).
    const login = (password:string, from:string, email = account.email) => api.inject({ method:'POST', url:'/api/auth/login', headers:{ 'cf-connecting-ip':from }, payload:{ email, password } });
    for (let i = 0; i < 10; i++) assert.equal((await login(`wrong-guess-${i}x`, `198.51.100.${i}`)).statusCode, 401);
    const locked = await login(account.password, '203.0.113.7'); // Even the right password, from a new address.
    assert.equal(locked.statusCode, 429);
    assert.equal(locked.json().code, 'login_locked');
    assert.ok(Number(locked.headers['retry-after']) > 0);
    // Other accounts, and emails without accounts, are unaffected (and answer the same way, revealing nothing).
    assert.equal((await login('wrong-guess-zz', '198.51.100.99', 'nobody@example.test')).statusCode, 401);
    // When the window has passed, the right password works and clears the count.
    await db.run('UPDATE login_failures SET started=started-?', 15 * 60_000 + 1000);
    assert.equal((await login(account.password, '203.0.113.7')).statusCode, 200);
    assert.equal((await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM login_failures WHERE email=?', account.email))!.n, 0);
    // A few wrong passwords then a right one start the count again from zero.
    for (let i = 0; i < 9; i++) await login(`wrong-guess-${i}y`, '198.51.100.50');
    assert.equal((await login(account.password, '198.51.100.50')).statusCode, 200);
    assert.equal((await login('wrong-guess-again', '198.51.100.51')).statusCode, 401);
  } finally { await api.close(); }
});
