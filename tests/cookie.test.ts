import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { apiDatabase, createApi } from '../server/node.js';

const WEB = { 'x-mypa-client':'web-cookie' };
const cookieOf = (setCookie:string|undefined) => /mypa_session=([^;]*)/.exec(setCookie ?? '')?.[1];

test('the website signs in with an HttpOnly cookie; phones keep their bearer token', async () => {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  try {
    const account = { email:'web@example.test', name:'Web', password:'long-password-123' };
    // Website: the session is a cookie, and the body carries no token for scripts to read.
    const web = await api.inject({ method:'POST', url:'/api/auth/register', headers:WEB, payload:account });
    assert.equal(web.statusCode, 201);
    assert.equal(web.json().token, undefined);
    assert.equal(web.json().user.email, account.email);
    const setCookie = web.headers['set-cookie'];
    assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Strict/); assert.match(setCookie, /Path=\/api/); assert.match(setCookie, /Max-Age=2592000/);
    const cookie = `mypa_session=${cookieOf(setCookie)}`;
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ ...WEB, cookie } })).statusCode, 200);
    // Without the app's own header the cookie is ignored, so another site cannot make requests that ride on it.
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ cookie } })).statusCode, 401);
    // Phones (no header) still get a token in the body, and no cookie.
    const phone = await api.inject({ method:'POST', url:'/api/auth/login', payload:{ email:account.email, password:account.password } });
    assert.match(phone.json().token, /^[\w-]{43}$/);
    assert.equal(phone.headers['set-cookie'], undefined);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ authorization:`Bearer ${phone.json().token}` } })).statusCode, 200);
    // Signing out on the website ends the session and clears the cookie; the phone's session is unaffected.
    const out = await api.inject({ method:'POST', url:'/api/auth/logout', headers:{ ...WEB, cookie }, payload:{} });
    assert.equal(out.statusCode, 200);
    assert.match(out.headers['set-cookie'], /mypa_session=;.*Max-Age=0/);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ ...WEB, cookie } })).statusCode, 401);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ authorization:`Bearer ${phone.json().token}` } })).statusCode, 200);
  } finally { await api.close(); }
});

test('cookie and token together, junk tokens, and signing out of a session that already ended', async () => {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  try {
    const reg = (email:string, headers = {}) => api.inject({ method:'POST', url:'/api/auth/register', headers, payload:{ email, name:email[0], password:'long-password-123' } });
    const web = await reg('webuser@example.test', WEB), cookie = `mypa_session=${cookieOf(web.headers['set-cookie'])}`;
    const phone = (await reg('phoneuser@example.test')).json<{ token:string }>().token;
    const me = async (headers:Record<string,string>) => { const r = await api.inject({ url:'/api/auth/me', headers }); return r.statusCode === 200 ? r.json().email : r.statusCode; };
    assert.equal(await me({ ...WEB, cookie, authorization:'Bearer junk' }), 'webuser@example.test'); // A malformed token is ignored.
    assert.equal(await me({ ...WEB, cookie, authorization:`Bearer ${phone}` }), 'phoneuser@example.test'); // A real token wins.
    // The session ends elsewhere (expired, or the admin reset the password); signing out still clears the cookie.
    await apiDatabase(api).run('DELETE FROM sessions');
    const out = await api.inject({ method:'POST', url:'/api/auth/logout', headers:{ ...WEB, cookie }, payload:{} });
    assert.equal(out.statusCode, 200);
    assert.match(out.headers['set-cookie'], /mypa_session=;.*Max-Age=0/);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/logout', payload:{} })).statusCode, 200); // Nothing to end: still fine.
  } finally { await api.close(); }
});

test('a website session saved as a token moves into the cookie, and a renewed session renews the cookie', async () => {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  try {
    const { token } = (await api.inject({ method:'POST', url:'/api/auth/register', payload:{ email:'old@example.test', name:'Old', password:'long-password-123' } })).json();
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/cookie', headers:{ authorization:`Bearer ${token}` }, payload:{} })).statusCode, 400); // Only for the website.
    const moved = await api.inject({ method:'POST', url:'/api/auth/cookie', headers:{ ...WEB, authorization:`Bearer ${token}` }, payload:{} });
    assert.equal(moved.statusCode, 200);
    assert.equal(cookieOf(moved.headers['set-cookie']), token); // The same session, now in the cookie.
    assert.match(moved.headers['set-cookie'], /HttpOnly/);
    // A session older than a day is renewed when used, and the website's cookie gets the new expiry too.
    const db = apiDatabase(api), hash = createHash('sha256').update(token).digest('hex');
    await db.run('UPDATE sessions SET expires=? WHERE hash=?', Date.now() + 5 * 86400_000, hash);
    const renewed = await api.inject({ url:'/api/auth/me', headers:{ ...WEB, cookie:`mypa_session=${token}` } });
    assert.equal(renewed.statusCode, 200);
    assert.match(renewed.headers['set-cookie'], /Max-Age=2592000/);
  } finally { await api.close(); }
});
