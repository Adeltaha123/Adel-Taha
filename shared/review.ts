import type { Language, Task } from './domain.js';
import { boardQuadrant, validDay } from './productivity.js';
import { addDays } from './calendar.js';

// The weekly review: what got done in the last 7 days, what slipped, and what the coming 7 days hold, with a
// suggestion for where to start. Built from the tasks on the device, so it works offline; on Sunday mornings the
// server sends an AI-written version by push (server/briefings.ts), like the morning briefing.

export type WeeklyReview = { title:string; body:string; lines:string[]; done:number; slipped:number; upcoming:number };
const short = (title:string, max = 50) => { const chars = Array.from(title.trim()); return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join(''); };
const count = (n:number, ar:boolean, one:string, two:string, many:string, en:string) => ar ? (n === 1 ? one : n === 2 ? two : `${n} ${many}`) : `${n} ${en}${n === 1 ? '' : 's'}`;

/** The review for the week ending the day before `day`, and the 7 days from `day`. */
export function weeklyReview(tasks:Task[], day:string, language:Language, at = Date.now()):WeeklyReview {
  const ar = language === 'ar', weekAgo = addDays(day, -7), weekAhead = addDays(day, 7), since = at - 7 * 86_400_000;
  const all = tasks.filter(t => t.kind === 'task');
  const done = all.filter(t => t.done && typeof t.doneAt === 'number' && t.doneAt >= since && t.doneAt <= at);
  const open = all.filter(t => !t.done);
  const slipped = open.filter(t => !!t.due && validDay(t.due) && t.due < day && t.due >= weekAgo);
  const olderOverdue = open.filter(t => !!t.due && validDay(t.due) && t.due < weekAgo);
  const upcoming = open.filter(t => !!t.due && t.due >= day && t.due < weekAhead);
  const busiest = [...upcoming.reduce((m, t) => m.set(t.due!, (m.get(t.due!) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const start = [...slipped, ...upcoming].sort((a, b) => boardQuadrant(a, day) - boardQuadrant(b, day) || (a.due ?? '').localeCompare(b.due ?? '') || (a.time ?? '99').localeCompare(b.time ?? '99'))[0];
  const lines:string[] = [];
  lines.push(done.length
    ? (ar ? `✅ خلّصت ${count(done.length, ar, 'مهمة واحدة', 'مهمتين', 'مهام', '')} الأسبوع اللي فات` : `✅ ${count(done.length, ar, '', '', '', 'task')} done last week`)
    : (ar ? '✅ مفيش مهام اتقفلت الأسبوع اللي فات — الأسبوع ده فرصة جديدة' : '✅ No tasks closed last week — a fresh start this week'));
  if (slipped.length || olderOverdue.length) {
    const n = slipped.length + olderOverdue.length;
    lines.push(ar ? `⚠️ ${count(n, ar, 'مهمة فاتت', 'مهمتين فاتوا', 'مهام فاتت', '')} ميعادها: حدّد لها ميعاد جديد أو شيلها` : `⚠️ ${count(n, ar, '', '', '', 'task')} slipped past ${n === 1 ? 'its date: give it a new one or drop it' : 'their dates: give them new ones or drop them'}`);
  }
  if (upcoming.length) {
    lines.push(ar ? `📅 الأسبوع الجاي فيه ${count(upcoming.length, ar, 'مهمة واحدة', 'مهمتين', 'مهام', '')}` : `📅 ${count(upcoming.length, ar, '', '', '', 'task')} in the coming 7 days`);
    if (busiest && busiest[1] > 1) {
      const name = new Date(`${busiest[0]}T12:00:00`).toLocaleDateString(ar ? 'ar-EG' : 'en-GB', { weekday:'long' });
      lines.push(ar ? `📈 أزحم يوم: ${name} (${busiest[1]})` : `📈 Busiest day: ${name} (${busiest[1]})`);
    }
  } else lines.push(ar ? '📅 مفيش مواعيد الأسبوع الجاي — وقت حلو تخطط' : '📅 Nothing scheduled for the coming week — a good time to plan');
  if (start) lines.push(ar ? `⭐ ابدأ بـ «${short(start.title)}»` : `⭐ Start with “${short(start.title)}”`);
  return { title:ar ? '🗓️ مراجعة الأسبوع' : '🗓️ Your weekly review', body:lines.join('\n'), lines, done:done.length, slipped:slipped.length + olderOverdue.length, upcoming:upcoming.length };
}
/** Sunday, the first day of the Egyptian work week, is when the review is sent. */
export const isReviewDay = (day:string) => validDay(day) && new Date(`${day}T12:00:00`).getDay() === 0;
