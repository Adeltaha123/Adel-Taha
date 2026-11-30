import { DEFAULT_SETTINGS, monthKey, type AppSettings, type Plan, type PlanInfo, type PromoPlan } from '../shared/plans.js';
import type { Db } from './db.js';
import { PublicError } from './public-error.js';

const MONTH_MS = 30 * 86400_000;
type PlanRow = { plan:Plan; plan_until:number|null };

/** Settings the super admin changes in the panel, over the built-in defaults. SUBSCRIBE_CONTACT stays as a fallback. */
export async function getSettings(db:Db):Promise<AppSettings> {
  const row = await db.get<{ value:string }>("SELECT value FROM settings WHERE key='app'");
  const saved = row ? JSON.parse(row.value) as Partial<AppSettings> : {};
  return { ...DEFAULT_SETTINGS, contact:process.env.SUBSCRIBE_CONTACT?.trim() ?? '', ...saved, pricing:{ ...DEFAULT_SETTINGS.pricing, ...saved.pricing } };
}
export async function saveSettings(db:Db, settings:AppSettings) {
  await db.run("INSERT INTO settings VALUES ('app',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(settings));
  return settings;
}

/** A plan from the users row's plan and plan_until columns (so lists can read it in the same query). */
export function planFrom(row:PlanRow|undefined, now = Date.now()) {
  const plan = row?.plan ?? 'free', until = row?.plan_until ?? null;
  return { plan, until, active:plan !== 'free' && (until === null || until > now) };
}
export async function planOf(db:Db, userId:string, now = Date.now()) {
  return planFrom(await db.get<PlanRow>('SELECT plan,plan_until FROM users WHERE id=?', userId), now);
}
/** A paid team covers its members' AI use; returns the first such team's name. One query, however many teams. */
async function coveringTeam(db:Db, userId:string, now:number) {
  const team = await db.get<{ name:string }>("SELECT w.name FROM workspaces w JOIN members m ON m.workspace_id=w.id JOIN users o ON o.id=w.owner_id WHERE m.user_id=? AND w.personal=0 AND o.plan='team' AND (o.plan_until IS NULL OR o.plan_until>?) LIMIT 1", userId, now);
  return team?.name ?? null;
}
type PromoRow = { code:string; plan:PromoPlan; percent:number; max_uses:number|null; uses:number; expires:number|null; active:number };
const usable = (promo:PromoRow|undefined, now:number) => !!promo && !!promo.active && (promo.expires === null || promo.expires > now);
export async function planInfo(db:Db, userId:string, now = Date.now()):Promise<PlanInfo> {
  const [own, settings, user] = await Promise.all([planOf(db,userId,now), getSettings(db), db.get<{ promo_code:string|null; is_admin:number }>('SELECT promo_code,is_admin FROM users WHERE id=?', userId)]);
  const coveredByTeam = own.active ? null : await coveringTeam(db,userId,now);
  // `paid` counts requests made while AI was unlimited; they never count against the free allowance.
  const used = await db.get<{ count:number }>('SELECT count-paid AS count FROM ai_usage WHERE user_id=? AND month=?', userId, monthKey(new Date(now)));
  const promo = user?.promo_code ? await db.get<PromoRow>('SELECT * FROM promo_codes WHERE code=?', user.promo_code) : undefined;
  // Paid plans, members of a paid team, and super admins have no monthly AI limit.
  return { ...own, aiUsed:used?.count ?? 0, aiLimit:own.active || coveredByTeam || user?.is_admin ? null : settings.freeAiPerMonth, coveredByTeam, contact:settings.contact,
    prices:{ personal:settings.personalPrice, team:settings.teamPrice },
    promo:usable(promo,now) ? { code:promo!.code, plan:promo!.plan, percent:promo!.percent } : null,
    isAdmin:Boolean(user?.is_admin) };
}
/** What OpenAI reported for one successful request. */
export interface AiUsage { kind:'chat'|'transcribe'; model:string; inputTokens?:number; outputTokens?:number; audioSeconds?:number }
const count = (value:unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
export interface AiMeter {
  /** OpenAI answered (and charged): keep the request counted and save its token use, even if the answer is unusable. */
  record(usage:AiUsage):Promise<void>;
  /** OpenAI never handled the request (unreachable, busy, refused): give the request back. */
  refund():Promise<void>;
}
/**
 * Takes one AI or voice request from this month's allowance before OpenAI is called, or refuses with 402 when a free
 * account has none left. Taking it is a single conditional update, so requests sent at the same moment cannot pass
 * the limit together (checking first and counting after the answer let a burst at 59 of 60 all through).
 */
export async function useAi(db:Db, userId:string, now = Date.now()):Promise<AiMeter> {
  const info = await planInfo(db,userId,now), month = monthKey(new Date(now));
  // `count` is every request this month (the admin totals); `paid` the ones made while AI was unlimited, so a plan
  // that lapses mid-month does not leave its paid use counted against the free allowance.
  const unlimited = info.aiLimit === null;
  const [, taken] = await db.batch([
    ['INSERT INTO ai_usage (user_id,month,count) VALUES (?,?,0) ON CONFLICT(user_id,month) DO NOTHING', userId, month],
    unlimited
      ? ['UPDATE ai_usage SET count=count+1,paid=paid+1 WHERE user_id=? AND month=?', userId, month]
      : ['UPDATE ai_usage SET count=count+1 WHERE user_id=? AND month=? AND count-paid<?', userId, month, info.aiLimit],
  ]);
  if (!taken) throw new PublicError(402,`You've used this month's ${info.aiLimit} free AI and voice requests. Upgrade to Personal for unlimited use.`,'ai_limit');
  let settled = false;
  return {
    async record(usage) {
      if (settled) return; settled = true;
      await db.run('INSERT INTO ai_events (user_id,at,kind,model,input_tokens,output_tokens,audio_seconds) VALUES (?,?,?,?,?,?,?)', userId, now, usage.kind, usage.model.slice(0,80), count(usage.inputTokens), count(usage.outputTokens), count(usage.audioSeconds));
    },
    async refund() {
      if (settled) return; settled = true;
      await db.run(unlimited ? 'UPDATE ai_usage SET count=count-1,paid=paid-1 WHERE user_id=? AND month=? AND count>0 AND paid>0' : 'UPDATE ai_usage SET count=count-1 WHERE user_id=? AND month=? AND count>0', userId, month);
    },
  };
}
/**
 * A Team plan covers TEAM_MAX_MEMBERS people in total across all of its owner's teams (the owner included), however
 * they are split into teams. Someone already in one of the owner's teams takes no new place.
 */
export async function hasTeamSeat(db:Db, ownerId:string, userId:string, seats:number) {
  const row = await db.get<{ people:number; already:number }>('SELECT COUNT(DISTINCT m.user_id) AS people, COALESCE(MAX(m.user_id=?),0) AS already FROM members m JOIN workspaces w ON w.id=m.workspace_id WHERE w.owner_id=? AND w.personal=0', userId, ownerId);
  return Boolean(row?.already) || (row?.people ?? 0) < seats;
}
export async function requireTeamPlan(db:Db, ownerId:string) {
  const owner = await planOf(db,ownerId);
  if (!owner.active || owner.plan !== 'team') throw new PublicError(402,'Teams need an active Team plan for the team owner.','team_plan');
}
/** Sets a plan for an account, extending a current paid period of the same plan. Used by npm run plan and the admin panel. */
export async function setPlan(db:Db, email:string, plan:Plan, months = 1, now = Date.now()) {
  const user = await db.get<{ id:string }>('SELECT id FROM users WHERE email=?', email.toLowerCase());
  if (!user) throw new PublicError(404,`No account uses ${email}.`);
  const current = await planOf(db,user.id,now);
  const start = current.active && current.plan === plan && current.until ? current.until : now;
  const until = plan === 'free' ? null : start + months * MONTH_MS;
  await db.run('UPDATE users SET plan=?,plan_until=? WHERE id=?', plan, until, user.id);
  return { plan, until };
}
/** Every account and its plan, for npm run plan. */
export async function listPlans(db:Db, now = Date.now()) {
  const users = await db.all<{ email:string; name:string } & PlanRow>('SELECT email,name,plan,plan_until FROM users ORDER BY email');
  return users.map(user => ({ email:user.email, name:user.name, ...planFrom(user,now) }));
}
/** Attaches a promo code to an account; a code counts once per account. */
export async function redeemPromo(db:Db, userId:string, code:string, now = Date.now()) {
  const normalized = code.trim().toUpperCase();
  const promo = await db.get<PromoRow>('SELECT * FROM promo_codes WHERE code=?', normalized);
  const invalid = () => new PublicError(404,'This promo code is not valid or has expired.','promo_invalid');
  if (!usable(promo,now)) throw invalid();
  const user = await db.get<{ promo_code:string|null }>('SELECT promo_code FROM users WHERE id=?', userId);
  if (user?.promo_code === normalized) return;
  // Counting the use is conditional, so the last available use cannot be taken twice.
  if (!await db.run('UPDATE promo_codes SET uses=uses+1 WHERE code=? AND (max_uses IS NULL OR uses<max_uses)', normalized)) throw new PublicError(409,'This promo code has been fully used.','promo_used_up');
  await db.run('UPDATE users SET promo_code=? WHERE id=?', normalized, userId);
}
