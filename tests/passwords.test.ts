import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, scryptSync } from 'node:crypto';
import { dummyCheck, hashPassword, needsRehash, verifyPassword } from '../server/passwords.js';
import { apiDatabase, createApi } from '../server/node.js';

// Runs with the given server settings, restoring the real ones afterwards.
async function withEnv(settings: Record<string, string | undefined>, run: () => Promise<void>) {
  const before = Object.fromEntries(Object.keys(settings).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(settings)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { await run(); } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}
const KEY = 'k'.repeat(43), FAST = '1000';

test('passwords are keyed with the server secret, so the database alone cannot be used to check guesses', () => withEnv({ PASSWORD_PEPPER:KEY, PASSWORD_ITERATIONS:FAST }, async () => {
  const stored = await hashPassword('correct horse battery');
  assert.match(stored, /^pbkdf2k\$1000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(await verifyPassword('correct horse battery', stored), true);
  assert.equal(await verifyPassword('wrong password!!', stored), false);
  assert.equal(needsRehash(stored), false);
  // The same hash with a different key does not accept the right password: the key is part of every check.
  await withEnv({ PASSWORD_PEPPER:'other-key-'.repeat(5) }, async () => assert.equal(await verifyPassword('correct horse battery', stored), false));
  // Without the key the server refuses loudly (a logged error), instead of telling everyone their password is wrong.
  await withEnv({ PASSWORD_PEPPER:undefined }, async () => { await assert.rejects(verifyPassword('correct horse battery', stored), /PASSWORD_PEPPER/); });
}));

test('older hashes keep working and are upgraded at sign-in, but never downgraded', async () => {
  let plain = '';
  await withEnv({ PASSWORD_PEPPER:undefined, PASSWORD_ITERATIONS:FAST }, async () => { plain = await hashPassword('long-password-123'); });
  assert.match(plain, /^pbkdf2\$1000\$/);
  const salt = randomBytes(16).toString('hex'), scrypted = `${salt}:${scryptSync('long-password-123', salt, 32).toString('hex')}`;
  await withEnv({ PASSWORD_PEPPER:KEY, PASSWORD_ITERATIONS:FAST }, async () => {
    // Plain PBKDF2 and the scrypt format from before still sign in, and are replaced by keyed hashes.
    assert.equal(await verifyPassword('long-password-123', plain), true);
    assert.equal(await verifyPassword('long-password-123', scrypted), true);
    assert.equal(needsRehash(plain), true);
    assert.equal(needsRehash(scrypted), true);
  });
  // With the key, a hash is brought to the configured rounds either way: more rounds than a Cloudflare request can
  // afford (a database moved from Node) are lowered, the key keeping it safe, and raising the setting upgrades.
  await withEnv({ PASSWORD_PEPPER:KEY, PASSWORD_ITERATIONS:'5000' }, async () => {
    const strong = await hashPassword('long-password-123');
    await withEnv({ PASSWORD_ITERATIONS:'5000' }, async () => assert.equal(needsRehash(strong), false));
    await withEnv({ PASSWORD_ITERATIONS:FAST }, async () => assert.equal(needsRehash(strong), true));
    await withEnv({ PASSWORD_ITERATIONS:'9000' }, async () => assert.equal(needsRehash(strong), true));
  });
  // Without the key, rounds are never lowered.
  await withEnv({ PASSWORD_PEPPER:undefined, PASSWORD_ITERATIONS:'5000' }, async () => {
    const plainStrong = await hashPassword('long-password-123');
    await withEnv({ PASSWORD_ITERATIONS:FAST }, async () => assert.equal(needsRehash(plainStrong), false));
  });
  // With no key configured, keyed hashes are not "upgraded" into something that cannot be checked.
  await withEnv({ PASSWORD_PEPPER:undefined, PASSWORD_ITERATIONS:FAST }, async () => assert.equal(needsRehash(`pbkdf2k$1000$${'a'.repeat(32)}$${'b'.repeat(64)}`), false));
});

test('turning the key on: existing accounts still sign in and are upgraded to keyed hashes on that sign-in', () => withEnv({ PASSWORD_PEPPER:undefined, PASSWORD_ITERATIONS:FAST }, async () => {
  const api = await createApi({ databasePath:':memory:', rateLimit:false });
  try {
    const account = { email:'early@example.test', name:'Early', password:'long-password-123' };
    assert.equal((await api.inject({ method:'POST', url:'/api/auth/register', payload:account })).statusCode, 201);
    const stored = async () => (await apiDatabase(api).get<{ password:string }>('SELECT password FROM users WHERE email=?', account.email))!.password;
    assert.match(await stored(), /^pbkdf2\$/);
    await withEnv({ PASSWORD_PEPPER:KEY }, async () => {
      const login = (password:string) => api.inject({ method:'POST', url:'/api/auth/login', payload:{ email:account.email, password } });
      assert.equal((await login(account.password)).statusCode, 200);
      assert.match(await stored(), /^pbkdf2k\$/);
      assert.equal((await login(account.password)).statusCode, 200); // And signs in with the keyed hash afterwards.
      assert.equal((await login('wrong-password-1')).statusCode, 401);
    });
  } finally { await api.close(); }
}));

test('accounts made through Google or Apple have no password, and checking one takes the usual time', () => withEnv({ PASSWORD_PEPPER:KEY, PASSWORD_ITERATIONS:'20000' }, async () => {
  const placeholder = `pbkdf2$1$${'c'.repeat(32)}${'d'.repeat(64)}`; // As server/oauth.ts creates them.
  const time = async (fn: () => Promise<unknown>) => { const t = performance.now(); await fn(); return performance.now() - t; };
  assert.equal(await verifyPassword('anything-at-all', placeholder), false);
  const social = await time(() => verifyPassword('anything-at-all', placeholder)), unknown = await time(() => dummyCheck('anything-at-all'));
  assert.ok(social > unknown / 3, `a social-only account answered in ${social.toFixed(1)} ms, an unknown email in ${unknown.toFixed(1)} ms`);
}));
