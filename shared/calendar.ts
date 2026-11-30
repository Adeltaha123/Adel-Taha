import type { Task } from './domain.js';
import { dayKey, validDay } from './productivity.js';
import { nextDue, normalizeRepeat } from './recurrence.js';

// The calendar view of tasks: month grids, weeks, and which tasks fall on which day, including the coming dates of
// repeating tasks (shown faded: they become real tasks only when the one before is completed).

const parse = (day:string) => { const [y, m, d] = day.split('-').map(Number); return new Date(y!, m! - 1, d!); };
export const addDays = (day:string, n:number) => { const d = parse(day); return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
/** The first day of the week: Sunday in Arabic (the Egyptian work week starts then), Monday in English. */
export const weekStartDay = (language:'en'|'ar') => language === 'ar' ? 0 : 1;
export function startOfWeek(day:string, language:'en'|'ar') {
  const offset = (parse(day).getDay() - weekStartDay(language) + 7) % 7;
  return addDays(day, -offset);
}
/** The days shown for a month: whole weeks from the one with the 1st to the one with the last day (35 or 42 days). */
export function monthDays(year:number, month:number, language:'en'|'ar') {
  const first = dayKey(new Date(year, month, 1)), last = dayKey(new Date(year, month + 1, 0));
  const days:string[] = [];
  for (let day = startOfWeek(first, language); day <= last || days.length % 7; day = addDays(day, 1)) days.push(day);
  return days;
}
export const weekDays = (day:string, language:'en'|'ar') => Array.from({ length:7 }, (_, i) => addDays(startOfWeek(day, language), i));

export type DayItem = { task:Task; projected:boolean };
/**
 * Tasks by day from `from` to `to` (inclusive). An open repeating task also appears on its coming dates in that
 * range (projected), up to `maxRepeats` each, unless a real task of the same series is already on that date.
 */
export function tasksByDay(tasks:Task[], from:string, to:string, maxRepeats = 62) {
  const days = new Map<string, DayItem[]>();
  const add = (day:string, item:DayItem) => { const list = days.get(day); if (list) list.push(item); else days.set(day, [item]); };
  const real = new Set<string>();
  for (const task of tasks) if (task.due && validDay(task.due)) { real.add(`${task.series ?? task.id}|${task.due}`); if (task.due >= from && task.due <= to) add(task.due, { task, projected:false }); }
  // Only the latest open task of each series repeats onward (an earlier one still open was skipped or is late).
  const latest = new Map<string, Task>();
  for (const task of tasks) {
    if (task.done || !task.due || !validDay(task.due) || !normalizeRepeat(task.repeat, task.due)) continue;
    const key = task.series ?? task.id, seen = latest.get(key);
    if (!seen || seen.due! < task.due) latest.set(key, task);
  }
  for (const task of latest.values()) {
    const repeat = normalizeRepeat(task.repeat, task.due)!;
    if (!task.due) continue;
    let day = task.due;
    for (let i = 0; i < maxRepeats; i++) {
      day = nextDue(day, repeat, addDays(day, 1));
      if (day > to) break;
      if (day >= from && !real.has(`${task.series ?? task.id}|${day}`)) add(day, { task, projected:true });
    }
  }
  for (const list of days.values()) list.sort((a, b) => Number(a.task.done) - Number(b.task.done) || (a.task.time ?? '99').localeCompare(b.task.time ?? '99') || (a.task.q ?? 2) - (b.task.q ?? 2));
  return days;
}
