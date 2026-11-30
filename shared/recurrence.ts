import type { Language, Repeat, Task } from './domain.js';
import { dayKey, validDay } from './productivity.js';

// Repeating tasks. One task stands for the current occurrence; completing it keeps it as done (so history and counts
// stay true) and adds the next occurrence as a new task.

export const WORK_DAYS = [0, 1, 2, 3, 4]; // Sunday to Thursday.
const KINDS = ['daily', 'weekly', 'monthly', 'yearly'] as const;
const parse = (key:string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y!, m! - 1, d!); };
const daysIn = (year:number, month:number) => new Date(year, month + 1, 0).getDate();
const weekStart = (date:Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay());

/** A repeat rule in its stored form, or null when it is not a usable one. Fills in the day of the month from `due`. */
export function normalizeRepeat(value:unknown, due?:string|null):Repeat|null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  const kind = KINDS.find(k => k === r.kind);
  if (!kind) return null;
  const every = Number.isInteger(r.every) && (r.every as number) >= 1 && (r.every as number) <= 365 ? r.every as number : 1;
  const out:Repeat = { kind };
  if (every > 1) out.every = every;
  if (kind === 'weekly' && Array.isArray(r.days)) {
    const days = [...new Set(r.days.filter((d):d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
    if (days.length) out.days = days;
  }
  if (kind === 'monthly' || kind === 'yearly') {
    const day = Number.isInteger(r.day) && (r.day as number) >= 1 && (r.day as number) <= 31 ? r.day as number : due && validDay(due) ? parse(due).getDate() : undefined;
    if (day) out.day = day;
  }
  return out;
}

/** The occurrence after `date`. */
function step(date:Date, repeat:Repeat, anchor:Date):Date {
  const every = repeat.every ?? 1, y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
  if (repeat.kind === 'daily') return new Date(y, m, d + every);
  if (repeat.kind === 'weekly') {
    if (!repeat.days?.length) return new Date(y, m, d + 7 * every);
    // The next listed weekday; with every > 1, only in weeks that are a multiple of `every` from the first one.
    for (let i = 1; i <= 7 * every + 7; i++) {
      const next = new Date(y, m, d + i), weeks = Math.round((weekStart(next).getTime() - weekStart(anchor).getTime()) / (7 * 86_400_000));
      if (repeat.days.includes(next.getDay()) && weeks % every === 0) return next;
    }
    return new Date(y, m, d + 7 * every);
  }
  const day = repeat.day ?? anchor.getDate();
  if (repeat.kind === 'monthly') { const month = m + every; return new Date(y, month, Math.min(day, daysIn(y, month))); }
  const year = y + every; return new Date(year, anchor.getMonth(), Math.min(day, daysIn(year, anchor.getMonth())));
}

/**
 * The next date after `due`. A task completed late does not leave a trail of missed ones: the next date is the
 * first one on or after today.
 */
export function nextDue(due:string, repeat:Repeat, today = dayKey()):string {
  const anchor = parse(due);
  let next = step(anchor, repeat, anchor);
  for (let guard = 0; dayKey(next) < today && guard < 5000; guard++) next = step(next, repeat, anchor);
  return dayKey(next);
}

/** The first date a new repeating rule applies to: today, or for chosen weekdays the first of them from today. */
export function firstDue(repeat:Repeat, today = dayKey()):string {
  if (repeat.kind !== 'weekly' || !repeat.days?.length || repeat.days.includes(parse(today).getDay())) return today;
  const start = parse(today);
  for (let i = 1; i <= 7; i++) { const next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i); if (repeat.days.includes(next.getDay())) return dayKey(next); }
  return today;
}

/**
 * Completing a task: the task itself marked done, and for a repeating task with a date, the next occurrence. The
 * next one's ID is its series and date, so two devices completing the same task offline add the same task once.
 */
export function completeTask(task:Task, now = new Date()):{ done:Task; next:Task|null } {
  const done:Task = { ...task, done:true, doneAt:now.getTime() };
  const repeat = normalizeRepeat(task.repeat, task.due);
  if (!repeat || !task.due || !validDay(task.due)) return { done, next:null };
  const series = (task.series ?? task.id).slice(0, 100), due = nextDue(task.due, repeat, dayKey(now));
  const { doneAt:_doneAt, checkInAfter:_after, checkInDismissedFor:_dismissed, updated:_updated, ...rest } = task;
  return { done, next:{ ...rest, id:`${series}-${due}`, series, due, repeat, done:false, items:(task.items ?? []).map(item => ({ ...item, done:false })) } };
}

const WEEKDAYS = { en:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], ar:['الحد','الاتنين','التلات','الأربع','الخميس','الجمعة','السبت'] };
/** A short description such as "Every 2 weeks · Sun, Wed" or "كل شهر". */
export function repeatLabel(repeat:Repeat, language:Language):string {
  const every = repeat.every ?? 1, ar = language === 'ar';
  if (repeat.kind === 'weekly' && repeat.days?.join() === WORK_DAYS.join() && every === 1) return ar ? 'أيام الشغل (الحد–الخميس)' : 'Work days (Sun–Thu)';
  const unit = { daily:['day','days','يوم','يومين','أيام'], weekly:['week','weeks','أسبوع','أسبوعين','أسابيع'], monthly:['month','months','شهر','شهرين','شهور'], yearly:['year','years','سنة','سنتين','سنين'] }[repeat.kind];
  const base = ar ? (every === 1 ? `كل ${unit[2]}` : every === 2 ? `كل ${unit[3]}` : `كل ${every} ${unit[4]}`) : every === 1 ? { daily:'Daily', weekly:'Weekly', monthly:'Monthly', yearly:'Yearly' }[repeat.kind] : `Every ${every} ${unit[1]}`;
  const days = repeat.kind === 'weekly' && repeat.days?.length ? ` · ${repeat.days.map(d => WEEKDAYS[ar ? 'ar' : 'en'][d]).join(ar ? '، ' : ', ')}` : '';
  return base + days;
}
