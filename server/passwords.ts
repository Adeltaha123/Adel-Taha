import { createHmac, pbkdf2 as pbkdf2Callback, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2 = promisify(pbkdf2Callback), scrypt = promisify(scryptCallback);
// PBKDF2-SHA256 with the iteration count stored in each hash, so it can be raised later without breaking logins.
// Cloudflare's free plan allows about 10 ms of CPU per request, which bounds the count there (PASSWORD_ITERATIONS
// in wrangler.toml); Node servers use a stronger default.
const DEFAULT_ITERATIONS = 210_000;
const iterations = () => Number(process.env.PASSWORD_ITERATIONS) || DEFAULT_ITERATIONS;
// With PASSWORD_PEPPER set (a server secret, never stored in the database), each password is first keyed with it
// (HMAC-SHA256). The few rounds the free plan allows would let a leaked database be cracked quickly; with the key
// kept elsewhere, the database alone is useless for guessing passwords. Losing the key makes every keyed password
// unusable, so it must be kept safe (see docs/CLOUDFLARE.md).
const pepper = () => process.env.PASSWORD_PEPPER?.trim() || '';
const keyed = (password: string, key: string) => createHmac('sha256', key).update(password).digest();
const derive = (password: string | Buffer, salt: string, count: number, length = 32) => pbkdf2(password, salt, count, length, 'sha256');

/** Stored as pbkdf2k$<iterations>$<salt hex>$<hash hex> when keyed with PASSWORD_PEPPER, otherwise pbkdf2$…. */
export async function hashPassword(password: string) {
  const count = iterations(), salt = randomBytes(16).toString('hex'), key = pepper();
  const hash = (await derive(key ? keyed(password, key) : password, salt, count)).toString('hex');
  return `${key ? 'pbkdf2k' : 'pbkdf2'}$${count}$${salt}$${hash}`;
}
/** Checks a password against a stored hash: keyed or plain PBKDF2, or the scrypt "salt:hash" format used before. */
export async function verifyPassword(password: string, stored: string) {
  const [kind, count, salt, expected] = stored.split('$');
  let actual: Buffer, wanted: Buffer;
  if ((kind === 'pbkdf2' || kind === 'pbkdf2k') && salt && expected) {
    const key = pepper();
    // Not "wrong password": every keyed password would fail. A server error is logged so the key is restored.
    if (kind === 'pbkdf2k' && !key) throw new Error('PASSWORD_PEPPER is not set, but passwords were stored with it. Restore the secret.');
    wanted = Buffer.from(expected, 'hex');
    actual = await derive(kind === 'pbkdf2k' ? keyed(password, key) : password, salt, Number(count), wanted.length);
  } else {
    const [legacySalt, legacyHash] = stored.split(':');
    // Accounts made through Google/Apple/Meta have no usable password; spend the usual time so the answer does not
    // reveal that the account exists.
    if (!legacySalt || !legacyHash) return dummyCheck(password);
    wanted = Buffer.from(legacyHash, 'hex');
    actual = await scrypt(password, legacySalt, wanted.length) as Buffer;
  }
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}
/** True when a stored hash should be replaced after a successful login: it lacks the key while one is set, or is in
 * an older format. With the key set, any other round count is brought to the configured one: the key protects the
 * hash, and more rounds than Cloudflare's free plan allows (a database moved from a Node server, 210,000) would make
 * each sign-in cost about 20 times its CPU limit and take measurably longer, revealing the account. Without the key,
 * rounds are only ever raised, never lowered. */
export function needsRehash(stored: string) {
  const [kind, count] = stored.split('$');
  if (kind !== 'pbkdf2' && kind !== 'pbkdf2k') return true;
  if (pepper()) return kind !== 'pbkdf2k' || Number(count) !== iterations();
  return Number(count) < iterations();
}
// Recovery codes ("forgot password" without email): 12 characters from an alphabet without look-alikes (no 0/O,
// 1/I/L), about 59 bits, shown as XXXX-XXXX-XXXX. Stored only as a keyed hash; guessing is limited by the same
// per-account lock as passwords.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newRecoveryCode() {
  const chars = Array.from(randomBytes(12), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}
/** The hash stored for a code, ignoring case, spaces and dashes as people type them. */
export function recoveryHash(code: string) {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return createHmac('sha256', `mypa-recovery:${pepper()}`).update(normalized).digest('hex');
}
export function sameRecoveryHash(code: string, stored: string | null | undefined) {
  const actual = Buffer.from(recoveryHash(code), 'hex'), wanted = Buffer.from(stored ?? '', 'hex');
  return wanted.length === actual.length && timingSafeEqual(actual, wanted);
}
/** Spends the same work as a real check, so unknown emails take as long as wrong passwords. */
export const dummyCheck = (password: string) => {
  const key = pepper();
  return derive(key ? keyed(password, key) : password, '0'.repeat(32), iterations()).then(() => false);
};
