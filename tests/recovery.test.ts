import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiDatabase, createApi } from '../server/node.js';
import { mailer, type Email } from '../server/email.js';

const SITE = 'https://pa.example';
async function setup(email:'on'|'off' = 'on') {
  const outbox:Email[] = [];
  const api = await createApi({ databasePath:':memory:', rateLimit:false, email:email === 'on' ? { appUrl:SITE, outbox:m => { outbox.push(m); } } : { appUrl:SITE, apiKey:'', from:'' } });
  const register = (address:string, language?:'en'|'ar', name = 'Sara Ali') => api.inject({ method:'POST', url:'/api/auth/register', payload:{ email:address, name, password:'long-password-123', ...(language ? { language } : {}) } });
  // Emails are sent after the response: wait for them.
  const mail = async (count:number) => { for (let i = 0; i < 50 && outbox.length < count; i++) await new Promise(r => setTimeout(r, 10)); return outbox; };
  const link = (m:Email) => /https:\/\/pa\.example\/[^\s"]+/.exec(m.text)![0];
  return { api, db:apiDatabase(api), outbox, register, mail, link };
}

test('a new account gets a verification email; its link works once and the account shows as verified', async () => {
  const { api, register, mail, link } = await setup();
  try {
    const { token, user } = (await register('sara@example.test', 'en')).json();
    assert.equal(user.verified, false);
    const [email] = await mail(1);
    assert.equal(email!.to, 'sara@example.test');
    assert.equal(email!.subject, 'Confirm your email for My PA');
    assert.match(email!.text, /^Hi Sara 👋/);
    const verify = link(email!);
    assert.match(verify, /^https:\/\/pa\.example\/api\/auth\/verify\?token=[\w-]{43}$/);
    const opened = await api.inject({ url:verify.replace(SITE, '') });
    assert.equal(opened.statusCode, 302);
    assert.equal(opened.headers.location, `${SITE}/?verified=1`);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ authorization:`Bearer ${token}` } })).json().verified, true);
    // The same link again, or a made-up one, does nothing.
    assert.equal((await api.inject({ url:verify.replace(SITE, '') })).headers.location, `${SITE}/?verified=0`);
    assert.equal((await api.inject({ url:'/api/auth/verify?token=nope' })).headers.location, `${SITE}/?verified=0`);
    // Signing in reports it too.
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/login', payload:{ email:'sara@example.test', password:'long-password-123' } })).json().user.verified, true);
  } finally { await api.close(); }
});

test('Arabic emails, "send again" at most 3 times an hour, and names cannot inject into the email', async () => {
  const { api, register, mail } = await setup();
  try {
    const { token } = (await register('omar@example.test', undefined, '<b>Omar</b> <script>x</script>')).json(); // No language: Arabic.
    const [first] = await mail(1);
    assert.equal(first!.subject, 'أكّد بريدك في My PA');
    assert.match(first!.html, /dir="rtl"/);
    assert.doesNotMatch(first!.html, /<script>|<b>Omar/); // Escaped.
    const again = () => api.inject({ method:'POST', url:'/api/auth/verify/send', headers:{ authorization:`Bearer ${token}` }, payload:{ language:'ar' } }).then(r => r.json().sent);
    assert.deepEqual([await again(), await again(), await again()], [true, true, false]); // 3 in the hour, counting the first.
  } finally { await api.close(); }
});

test('forgot password: a one-time link, a new password, every other session ended, the lock lifted', async () => {
  const { api, db, outbox, register, mail, link } = await setup();
  try {
    const { token:oldSession } = (await register('lina@example.test', 'en')).json();
    await mail(1); outbox.length = 0;
    // The same answer for an email with no account, and no email is sent.
    assert.deepEqual((await api.inject({ method:'POST', url:'/api/auth/forgot', payload:{ email:'nobody@example.test', language:'en' } })).json(), { ok:true });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(outbox.length, 0);
    // Locked out by wrong passwords first.
    await db.run('INSERT INTO login_failures (email,count,started) VALUES (?,?,?)', 'lina@example.test', 50, Date.now());
    assert.deepEqual((await api.inject({ method:'POST', url:'/api/auth/forgot', payload:{ email:'LINA@example.test', language:'en' } })).json(), { ok:true });
    const [email] = await mail(1);
    assert.equal(email!.subject, 'Reset your My PA password');
    const resetLink = link(email!), resetToken = /#reset=([\w-]{43})$/.exec(resetLink)![1]!;
    assert.match(resetLink, /^https:\/\/pa\.example\/#reset=/); // A fragment: it never reaches a server log.
    const reset = (password:string, t = resetToken) => api.inject({ method:'POST', url:'/api/auth/reset', payload:{ token:t, password } });
    assert.equal((await reset('short')).statusCode, 400);
    const done = await reset('brand-new-password-1');
    assert.equal(done.statusCode, 200);
    assert.equal(done.json().user.verified, true); // The email is proved by the reset.
    // The link works once; the old password and the old session stop working; the new password works, lock lifted.
    assert.equal((await reset('another-password-22')).statusCode, 400);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ authorization:`Bearer ${oldSession}` } })).statusCode, 401);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/login', payload:{ email:'lina@example.test', password:'long-password-123' } })).statusCode, 401);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/login', payload:{ email:'lina@example.test', password:'brand-new-password-1' } })).statusCode, 200);
    // An expired link is refused.
    await api.inject({ method:'POST', url:'/api/auth/forgot', payload:{ email:'lina@example.test', language:'ar' } });
    const [, second] = await mail(2);
    assert.equal(second!.subject, 'تغيير كلمة السر في My PA');
    await db.run("UPDATE email_tokens SET expires=? WHERE kind='reset'", Date.now() - 1);
    assert.equal((await reset('brand-new-password-2', /#reset=([\w-]{43})/.exec(second!.text)![1])).statusCode, 400);
  } finally { await api.close(); }
});

test('without an email service, registration still works and the email features say they are off', async () => {
  const { api, register } = await setup('off');
  try {
    assert.deepEqual((await api.inject({ url:'/api/auth/recovery' })).json(), { enabled:false });
    const { token } = (await register('quiet@example.test')).json();
    assert.ok(token);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/forgot', payload:{ email:'quiet@example.test' } })).statusCode, 503);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/verify/send', headers:{ authorization:`Bearer ${token}` }, payload:{} })).statusCode, 503);
  } finally { await api.close(); }
});

test('recovery codes: shown once at registration, accepted however they are typed, single use, and guarded by the lock', async () => {
  const api = await createApi({ databasePath:':memory:', addressSource:'cloudflare', email:{ apiKey:'', from:'' } });
  try {
    const from = (n:number) => ({ 'cf-connecting-ip':`198.51.100.${n}` });
    const created = (await api.inject({ method:'POST', url:'/api/auth/register', headers:from(1), payload:{ email:'nour@example.test', name:'Nour', password:'long-password-123' } })).json();
    assert.match(created.recoveryCode, /^[A-HJ-KMNP-Z2-9]{4}-[A-HJ-KMNP-Z2-9]{4}-[A-HJ-KMNP-Z2-9]{4}$/); // No 0/O, 1/I/L.
    assert.equal(created.user.hasRecovery, true);
    const recover = (code:string, password = 'brand-new-password-1', email = 'nour@example.test', n = 2) => api.inject({ method:'POST', url:'/api/auth/recover', headers:from(n), payload:{ email, code, password } });
    // A wrong code and an email with no account get the same answer.
    assert.equal((await recover('AAAA-BBBB-CCCC')).json().error, 'Email or recovery code is incorrect.');
    assert.equal((await recover(created.recoveryCode, undefined, 'nobody@example.test')).json().error, 'Email or recovery code is incorrect.');
    // Typed in lower case, with spaces instead of dashes: still accepted. It signs in and gives a new code.
    const typed = created.recoveryCode.toLowerCase().replace(/-/g, ' ');
    const done = await recover(typed);
    assert.equal(done.statusCode, 200, done.body);
    assert.match(done.json().recoveryCode, /^\w{4}-\w{4}-\w{4}$/);
    assert.notEqual(done.json().recoveryCode, created.recoveryCode);
    // The old code is used up, the old session and password stop working, the new password works.
    assert.equal((await recover(created.recoveryCode, 'another-password-22')).statusCode, 401);
    assert.equal((await api.inject({ url:'/api/auth/me', headers:{ authorization:`Bearer ${created.token}` } })).statusCode, 401);
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/login', headers:from(3), payload:{ email:'nour@example.test', password:'long-password-123' } })).statusCode, 401);
    const login = await api.inject({ method:'POST', url:'/api/auth/login', headers:from(4), payload:{ email:'nour@example.test', password:'brand-new-password-1' } });
    assert.equal(login.statusCode, 200);
    // Making a new code from Account replaces the one before it.
    const fresh = (await api.inject({ method:'POST', url:'/api/auth/recovery-code', headers:{ ...from(5), authorization:`Bearer ${login.json().token}` }, payload:{} })).json().recoveryCode;
    assert.equal((await recover(done.json().recoveryCode, 'third-password-333', undefined, 6)).statusCode, 401);
    const third = await recover(fresh, 'third-password-333', undefined, 7);
    assert.equal(third.statusCode, 200);
    // Guessing codes counts toward the same lock as passwords: after 10 attempts, even the right code waits.
    for (let i = 0; i < 10; i++) await recover(`WRNG-${String(i).padStart(4, 'A')}-CODE`, undefined, undefined, 20 + i);
    const locked = await recover(third.json().recoveryCode, undefined, undefined, 40);
    assert.equal(locked.statusCode, 429);
    assert.equal(locked.json().code, 'login_locked');
  } finally { await api.close(); }
});

test('emails go out through Brevo with the configured sender', async () => {
  let request:{ url:string; init:RequestInit } | undefined;
  const fetch = (async (url:string, init:RequestInit) => { request = { url, init }; return new Response('{"messageId":"x"}', { status:201 }); }) as unknown as typeof globalThis.fetch;
  const mail = mailer({ apiKey:'brevo-key', from:'me@gmail.example', fromName:'My PA', fetch });
  assert.equal(mail.enabled, true);
  await mail.send({ to:'sara@example.test', subject:'Hi', text:'Hello', html:'<p>Hello</p>' });
  assert.equal(request!.url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(new Headers(request!.init.headers).get('api-key'), 'brevo-key');
  assert.deepEqual(JSON.parse(String(request!.init.body)), { sender:{ email:'me@gmail.example', name:'My PA' }, to:[{ email:'sara@example.test' }], subject:'Hi', textContent:'Hello', htmlContent:'<p>Hello</p>' });
  // Brevo refusing is reported, not hidden.
  await assert.rejects(mailer({ apiKey:'k', from:'f@x.example', fetch:(async () => new Response('', { status:401 })) as unknown as typeof globalThis.fetch }).send({ to:'a@b.example', subject:'s', text:'t', html:'h' }), /401/);
});
