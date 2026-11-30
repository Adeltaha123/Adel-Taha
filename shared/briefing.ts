import type { Language, Task } from './domain.js';
import { greeting } from './checkins.js';
import { scheduleClashes } from './conflicts.js';
import { boardQuadrant, validDay } from './productivity.js';

// The morning briefing: a short summary of one day's tasks, for the morning notification and the Today screen.
// Built on the device from the tasks themselves, so it works offline and costs nothing.

/** review: the weekly review on Sunday mornings at the same time (shared/review.ts). */
export const DEFAULT_BRIEFING = { on:true, time:'08:00', review:true };
export type BriefingSettings = { on:boolean; time:string; review:boolean };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Briefing settings as stored, or the defaults for anything missing or malformed. */
export function briefingSettings(value:unknown):BriefingSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<BriefingSettings>;
  return { on:typeof v.on === 'boolean' ? v.on : DEFAULT_BRIEFING.on, time:typeof v.time === 'string' && TIME.test(v.time) ? v.time : DEFAULT_BRIEFING.time,
    review:typeof v.review === 'boolean' ? v.review : DEFAULT_BRIEFING.review };
}

export type Briefing = { title:string; body:string; lines:string[]; today:number; overdue:number; clashes:number };
const short = (title:string, max = 60) => { const chars = Array.from(title.trim()); return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join(''); };

/**
 * The briefing for `day`: how many tasks are due, the first one with a time, the most important one, overdue tasks
 * and times that clash. `at` is when it is read, for the greeting.
 */
export function briefingFor(tasks:Task[], day:string, language:Language, name = '', at = Date.now()):Briefing {
  const ar = language === 'ar';
  const open = tasks.filter(t => t.kind === 'task' && !t.done);
  const today = open.filter(t => t.due === day).sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99') || boardQuadrant(a, day) - boardQuadrant(b, day));
  const overdue = open.filter(t => !!t.due && validDay(t.due) && t.due < day);
  const timed = today.filter(t => t.time && TIME.test(t.time));
  const first = timed[0];
  // The most important: one the user marked urgent and important (today's first, then the oldest overdue), else what
  // the board puts first (overdue counts as urgent there), today's before older ones.
  const byDue = (a:Task, b:Task) => (b.due === day ? 1 : 0) - (a.due === day ? 1 : 0) || (a.due ?? '').localeCompare(b.due ?? '');
  const top = [...today, ...overdue].filter(t => t.q === 1).sort(byDue)[0] ?? [...today, ...overdue].sort((a, b) => boardQuadrant(a, day) - boardQuadrant(b, day) || byDue(a, b))[0];
  // Pairs of today's timed tasks at the same time or within an hour of each other.
  const clashes = timed.reduce((n, t, i) => n + scheduleClashes(t, timed.slice(i + 1)).length, 0);
  const lines:string[] = [];
  if (!today.length && !overdue.length) lines.push(ar ? 'يومك فاضي النهاردة 🌿 وقت حلو تخطط للي جاي.' : 'Nothing due today 🌿 A good day to plan ahead.');
  else {
    if (today.length) lines.push(ar ? `📋 النهاردة عندك ${today.length === 1 ? 'مهمة واحدة' : today.length === 2 ? 'مهمتين' : `${today.length} مهام`}` : `📋 ${today.length} task${today.length === 1 ? '' : 's'} today`);
    if (first) lines.push(ar ? `⏰ أولها الساعة ${first.time}: «${short(first.title)}»` : `⏰ First at ${first.time}: “${short(first.title)}”`);
    if (top && top !== first) lines.push(ar ? `⭐ الأهم: «${short(top.title)}»` : `⭐ Most important: “${short(top.title)}”`);
    if (overdue.length) lines.push(ar ? `⚠️ ${overdue.length === 1 ? 'مهمة متأخرة' : `${overdue.length} مهام متأخرة`} من قبل` : `⚠️ ${overdue.length} overdue from before`);
    if (clashes) lines.push(ar ? `🔁 ${clashes === 1 ? 'ميعادين قريبين من بعض' : `${clashes} مواعيد متقاربة`} — راجعهم` : `🔁 ${clashes === 1 ? 'Two times are' : `${clashes} pairs of times are`} close together — worth a look`);
  }
  return { title:greeting(at, language, name), body:lines.join('\n'), lines, today:today.length, overdue:overdue.length, clashes };
}
