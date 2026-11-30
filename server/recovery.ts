import { createHash, randomBytes } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { Db } from './db.js';
import { body, HttpError } from './http.js';
import { hashPassword, newRecoveryCode, recoveryHash, sameRecoveryHash } from './passwords.js';
import { accountEmail, type Mailer } from './email.js';
import type { User } from '../shared/api.js';

// Email verification and "forgot password" (server/email.ts sends the emails). Links are random, single use, stored
// only as hashes, and expire: 48 hours to verify, 1 hour to reset. Verifying proves the email belongs to the account;
// a reset (which also proves it) lets the real owner take back an account someone registered with their email.

const HOUR = 3600_000, VERIFY_FOR = 48 * HOUR, RESET_FOR = HOUR, PER_HOUR = 3;
const hash = (value:string) => createHash('sha256').update(value).digest('hex');
const language = z.enum(['en', 'ar']).default('ar');
type Hooks = { userFor:(c:Context) => Promise<User>; session:(user:User, c?:Context) => Promise<object>; limit:(name:string, max:number, per?:'address'|'session') => MiddlewareHandler; later:(c:Context, work:Promise<unknown>) => void;
  /** The per-account lock shared with signing in (app.ts): counts an attempt, refusing when there were too many. */
  countAttempt:(c:Context, email:string) => Promise<void>; clearAttempts:(email:string) => Promise<void> };

/** A new link of this kind for the account, unless PER_HOUR were already sent in the last hour (null then). */
async function newToken(db:Db, userId:string, kind:'verify'|'reset', lifetime:number, now = Date.now()) {
  const recent = await db.get<{ n:number }>('SELECT COUNT(*) AS n FROM email_tokens WHERE user_id=? AND kind=? AND created>?', userId, kind, now - HOUR);
  if ((recent?.n ?? 0) >= PER_HOUR) return null;
  const token = randomBytes(32).toString('base64url');
  await db.batch([['DELETE FROM email_tokens WHERE expires<=?', now], ['INSERT INTO email_tokens (hash,user_id,kind,created,expires) VALUES (?,?,?,?,?)', hash(token), userId, kind, now, now + lifetime]]);
  return token;
}

/** Sends the verification email; false when it was not sent (no email service, or too many in the last hour). */
export async function sendVerification(db:Db, mail:Mailer, user:{ id:string; email:string; name:string }, lang:'en'|'ar') {
  if (!mail.enabled) return false;
  const token = await newToken(db, user.id, 'verify', VERIFY_FOR);
  if (!token) return false;
  const link = `${mail.appUrl}/api/auth/verify?token=${token}`, first = user.name.split(/\s+/)[0] ?? '';
  await mail.send(lang === 'ar'
    ? accountEmail(user.email, 'ar', 'أكّد بريدك في My PA', [`أهلاً ${first} 👋`, 'دوس على الزرار علشان تأكد إن البريد ده بتاعك. ده بيخليك دايماً قادر ترجّع حسابك لو نسيت كلمة السر.'], 'تأكيد البريد', link, 'الرابط شغال ٤٨ ساعة. لو ماعملتش حساب في My PA، تجاهل الرسالة دي.')
    : accountEmail(user.email, 'en', 'Confirm your email for My PA', [`Hi ${first} 👋`, 'Tap the button to confirm this email is yours. It means you can always get back into your account if you forget your password.'], 'Confirm email', link, 'The link works for 48 hours. If you did not create a My PA account, you can ignore this email.'));
  return true;
}

export function registerRecovery(app:Hono, db:Db, mail:Mailer, hooks:Hooks) {
  // Recovery codes: "forgot password" without email. Each account can have one code, shown once; using it sets a new
  // password and replaces the code (it works once). Guesses count toward the same per-account lock as passwords.
  app.post('/api/auth/recovery-code', hooks.limit('recovery-code', 10, 'session'), async c => {
    const user = await hooks.userFor(c), recoveryCode = newRecoveryCode();
    await db.run('UPDATE users SET recovery_hash=? WHERE id=?', recoveryHash(recoveryCode), user.id);
    return c.json({ recoveryCode });
  });
  app.post('/api/auth/recover', hooks.limit('auth', 30), async c => {
    const input = await body(c, z.object({ email:z.string().email().max(254).transform(v => v.toLowerCase()), code:z.string().min(8).max(40), password:z.string().min(10).max(128) }));
    await hooks.countAttempt(c, input.email);
    const user = await db.get<User & { disabled:number; recovery_hash:string|null; email_verified:number }>('SELECT id,email,name,disabled,recovery_hash,email_verified FROM users WHERE email=?', input.email);
    // The same answer, after the same work, for an unknown email, an account without a code, and a wrong code.
    if (!sameRecoveryHash(input.code, user?.recovery_hash) || !user) throw new HttpError(401, 'Email or recovery code is incorrect.');
    if (user.disabled) throw new HttpError(403, 'This account has been disabled. Contact the app owner.');
    const recoveryCode = newRecoveryCode();
    // Changed only if the code is still the one checked, so the same code cannot be used twice at the same moment.
    const [changed] = await db.batch([
      ['UPDATE users SET password=?,recovery_hash=? WHERE id=? AND recovery_hash=?', await hashPassword(input.password), recoveryHash(recoveryCode), user.id, user.recovery_hash],
      ['DELETE FROM sessions WHERE user_id=? AND (SELECT recovery_hash FROM users WHERE id=?)=?', user.id, user.id, recoveryHash(recoveryCode)],
    ]);
    if (!changed) throw new HttpError(401, 'Email or recovery code is incorrect.');
    await hooks.clearAttempts(user.email);
    const signedIn = await hooks.session({ id:user.id, email:user.email, name:user.name, verified:Boolean(user.email_verified), hasRecovery:true }, c);
    return c.json({ ...signedIn, recoveryCode });
  });

  /** Whether emails can be sent, so the app shows "Forgot password?" and the verification reminder. */
  app.get('/api/auth/recovery', c => c.json({ enabled:mail.enabled }));

  app.post('/api/auth/verify/send', hooks.limit('verify-send', 5, 'session'), async c => {
    const user = await hooks.userFor(c), { language:lang } = await body(c, z.object({ language }));
    if (user.verified) return c.json({ sent:false, verified:true });
    if (!mail.enabled) throw new HttpError(503, 'Email is not set up on the server yet.');
    return c.json({ sent:await sendVerification(db, mail, user, lang), verified:false });
  });

  // The link in the email. Verifies, then takes the browser back to the app with the result.
  app.get('/api/auth/verify', async c => {
    const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/).safeParse(c.req.query('token'));
    const row = token.success ? await db.get<{ user_id:string }>("SELECT user_id FROM email_tokens WHERE hash=? AND kind='verify' AND expires>?", hash(token.data), Date.now()) : undefined;
    if (row) await db.batch([['UPDATE users SET email_verified=1 WHERE id=?', row.user_id], ["DELETE FROM email_tokens WHERE user_id=? AND kind='verify'", row.user_id]]);
    return c.redirect(`${mail.appUrl}/?verified=${row ? 1 : 0}`, 302);
  });

  // Always the same answer, whether or not the email has an account, so it cannot be used to find out who is signed up.
  app.post('/api/auth/forgot', hooks.limit('forgot', 10), async c => {
    const input = await body(c, z.object({ email:z.string().email().max(254).transform(v => v.toLowerCase()), language }));
    if (!mail.enabled) throw new HttpError(503, 'Password reset by email is not set up yet. Contact the app owner.');
    hooks.later(c, (async () => {
      const user = await db.get<{ id:string; email:string; name:string; disabled:number }>('SELECT id,email,name,disabled FROM users WHERE email=?', input.email);
      if (!user || user.disabled) return;
      const token = await newToken(db, user.id, 'reset', RESET_FOR);
      if (!token) return;
      const link = `${mail.appUrl}/#reset=${token}`, first = user.name.split(/\s+/)[0] ?? '';
      await mail.send(input.language === 'ar'
        ? accountEmail(user.email, 'ar', 'تغيير كلمة السر في My PA', [`أهلاً ${first}`, 'حد طلب تغيير كلمة السر لحسابك في My PA. دوس على الزرار واختار كلمة سر جديدة.'], 'اختار كلمة سر جديدة', link, 'الرابط شغال ساعة واحدة ولمرة واحدة. لو ماطلبتش ده، تجاهل الرسالة: كلمة السر مش هتتغير.')
        : accountEmail(user.email, 'en', 'Reset your My PA password', [`Hi ${first}`, 'Someone asked to reset the password for your My PA account. Tap the button to choose a new one.'], 'Choose a new password', link, 'The link works once, for one hour. If you did not ask for this, ignore this email: your password stays the same.'));
    })());
    return c.json({ ok:true });
  });

  // Setting the new password also proves the email is theirs, ends every other session, lifts a sign-in lock, and
  // signs them in here.
  app.post('/api/auth/reset', hooks.limit('reset', 10), async c => {
    const input = await body(c, z.object({ token:z.string().regex(/^[A-Za-z0-9_-]{43}$/), password:z.string().min(10).max(128) }));
    const row = await db.get<{ user_id:string }>("SELECT user_id FROM email_tokens WHERE hash=? AND kind='reset' AND expires>?", hash(input.token), Date.now());
    // Claimed in one statement, so the same link cannot be used twice at the same moment.
    if (!row || !await db.run("DELETE FROM email_tokens WHERE hash=? AND kind='reset'", hash(input.token))) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.');
    const user = (await db.get<User & { disabled:number }>('SELECT id,email,name,disabled FROM users WHERE id=?', row.user_id))!;
    if (user.disabled) throw new HttpError(403, 'This account has been disabled. Contact the app owner.');
    await db.batch([
      ['UPDATE users SET password=?,email_verified=1 WHERE id=?', await hashPassword(input.password), user.id],
      ['DELETE FROM sessions WHERE user_id=?', user.id],
      ["DELETE FROM email_tokens WHERE user_id=? AND kind='reset'", user.id],
      ['DELETE FROM login_failures WHERE email=?', user.email],
    ]);
    return c.json(await hooks.session({ id:user.id, email:user.email, name:user.name, verified:true, hasRecovery:Boolean((await db.get<{ h:number }>('SELECT recovery_hash IS NOT NULL AS h FROM users WHERE id=?', user.id))?.h) }, c));
  });
}
