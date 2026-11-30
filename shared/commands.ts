import type { Repeat, Task } from './domain.js';
import { WORK_DAYS, firstDue, nextDue, normalizeRepeat } from './recurrence.js';
/** `repeat` is present only when the command said the task repeats. */
export type Command = { kind: 'add'; title: string; due: string | null; time: string | null; repeat?: Repeat } | { kind: 'note'; text: string } | { kind: 'complete'; id: string; title: string };
const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;

// Commands are matched against a folded copy of the text, so every common spelling works: diacritics (غدًا, خلّصت),
// tatweel and invisible direction marks are dropped; أ إ آ ٱ → ا, ى → ي, ة → ه; Arabic-Indic and Persian digits → 0-9.
// `at` maps each folded position back to the original, so titles and notes are saved exactly as the user typed them.
const IGNORED = /[ً-ٰٟـ​-‏؜‪-‮⁦-⁩﻿]/;
const FOLDS: Record<string, string> = { 'أ':'ا', 'إ':'ا', 'آ':'ا', 'ٱ':'ا', 'ى':'ي', 'ة':'ه' };
function fold(input: string) {
  let text = ''; const at: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!, code = ch.charCodeAt(0);
    if (IGNORED.test(ch)) continue;
    text += code >= 0x660 && code <= 0x669 ? String(code - 0x660) : code >= 0x6f0 && code <= 0x6f9 ? String(code - 0x6f0) : FOLDS[ch] ?? ch;
    at.push(i);
  }
  at.push(input.length);
  return { text, at };
}
const titleKey = (value: string) => fold(value).text.replace(/\s+/g, ' ').trim().toLocaleLowerCase();

// All patterns below run on folded text (so ة is written ه, أ is written ا, and digits are 0-9).
const NOTE = /^(?:note|save note|ملاحظه|احفظ ملاحظه|سجل ملاحظه)\s+/iu;
const COMPLETE = /^(?:complete|finish|mark done|انجز|خلصت|خلص)\s+/iu;
const ADD = /^(?:add(?: task)?|remind me to|اضف(?: مهمه)?|ضيف(?: مهمه)?|اضافه(?: مهمه)?)\s+/iu;
const DAY = /\s+(today|tomorrow|اليوم|النهارده|النهاردا|انهارده|بعد بكره|بعد بكرا|بعد غد|بعد الغد|بكره|بكرا|غدا|الغد)\s*$/iu;
// "at 3", "الساعة ٣:٣٠", "ع الساعة ٣ ونص", "الساعة ٤ إلا ربع", with an optional am/pm or Arabic time of day.
const CLOCK = /\s+(?:(?:ع|علي)\s+)?(?:at|الساعه)\s*(\d{1,2})(?:[:٫](\d{2})|\s*(?:و\s*(نص|ربع|ثلث)|(الا)\s*(ربع|ثلث)))?\s*(a\.?m\.?|p\.?m\.?|صباحا|الصباح|الصبح|الفجر|فجرا|ص|مساءا|مساء|المسا|مسا|بعد الظهر|بعد الضهر|الظهر|الضهر|ظهرا|العصر|عصرا|المغرب|بالليل|الليل|ليلا|م)?\s*$/iu;
// "every day", "every 2 weeks", "every Monday and Thursday", "on weekdays", "كل يوم", "يوميا", "كل يومين",
// "كل ٣ ايام", "كل يوم حد", "كل اتنين وخميس", "ايام الشغل", "كل شهر"… (folded: ة→ه, digits 0-9, no diacritics).
const EN_DAY = '(?:sun|mon|tues|wednes|thurs|fri|satur)day';
const AR_DAY = '(?:ال)?(?:حد|احد|اتنين|اثنين|تنين|تلات|ثلاث|ثلاثا|ثلاثاء|اربع|اربعا|اربعاء|خميس|جمعه|سبت)';
const REPEAT = new RegExp(`\\s+(daily|weekly|monthly|yearly|(?:on\\s+)?weekdays|every\\s+(?:work\\s*days?|weekdays?|${EN_DAY}(?:\\s*(?:,|and|&)\\s*${EN_DAY})*|(?:other\\s+|\\d+\\s+)?(?:days?|weeks?|months?|years?))|يوميا|اسبوعيا|شهريا|سنويا|(?:كل\\s+)?ايام\\s+الشغل|كل\\s+(?:يوم\\s+)?${AR_DAY}(?:\\s*(?:و|،|,)\\s*(?:يوم\\s+)?${AR_DAY})*|كل\\s+(?:\\d+\\s+)?(?:يوم|يومين|ايام|اسبوع|اسبوعين|اسابيع|شهر|شهرين|شهور|اشهر|سنه|سنتين|سنين|سنوات))\\s*$`, 'iu');
const EN_WEEKDAYS = ['sun', 'mon', 'tues', 'wednes', 'thurs', 'fri', 'satur'];
const AR_WEEKDAYS: [RegExp, number][] = [[/^(?:ال)?ا?حد$/, 0], [/^(?:ال)?(?:اتنين|اثنين|تنين)$/, 1], [/^(?:ال)?(?:تلات|ثلاث|ثلاثا|ثلاثاء)$/, 2], [/^(?:ال)?(?:اربع|اربعا|اربعاء)$/, 3], [/^(?:ال)?خميس$/, 4], [/^(?:ال)?جمعه$/, 5], [/^(?:ال)?سبت$/, 6]];
const AR_DAYS_ONLY = new RegExp(`^${AR_DAY}(?:\\s*(?:و|،|,)\\s*(?:يوم\\s+)?${AR_DAY})*$`);
function readRepeat(phrase: string): Repeat {
  const p = phrase.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/work ?days?|weekdays?|ايام الشغل/.test(p)) return { kind:'weekly', days:WORK_DAYS };
  // Named weekdays: "every Monday and Thursday", "كل يوم حد", "كل اتنين وخميس".
  const english = [...p.matchAll(/(sun|mon|tues|wednes|thurs|fri|satur)day/g)].map(m => EN_WEEKDAYS.indexOf(m[1]!));
  if (english.length) return { kind:'weekly', days:english };
  const arabic = /^كل (?:يوم )?(.+)$/.exec(p)?.[1];
  if (arabic && AR_DAYS_ONLY.test(arabic)) {
    const days = arabic.split(/\s*[،,]\s*|\s*(?:^|\s)و\s*/).map(w => w.replace(/^يوم\s+/, '').trim()).filter(Boolean).flatMap(w => AR_WEEKDAYS.filter(([re]) => re.test(w)).map(([, d]) => d));
    if (days.length) return { kind:'weekly', days };
  }
  const n = Number(/\d+/.exec(p)?.[0] ?? 0), every = n || (/other|يومين|اسبوعين|شهرين|سنتين/.test(p) ? 2 : 1);
  const kind: Repeat['kind'] = /week|اسبوع|اسابيع/.test(p) ? 'weekly' : /month|شهر|شهور|اشهر/.test(p) ? 'monthly' : /year|سنه|سنتين|سنين|سنوات|سنوي/.test(p) ? 'yearly' : 'daily';
  return every > 1 ? { kind, every } : { kind };
}
const FRACTION: Record<string, number> = { 'نص':30, 'ربع':15, 'ثلث':20 };
const MORNING = new Set(['am','صباحا','الصباح','الصبح','الفجر','فجرا','ص']);
const MIDDAY = new Set(['بعد الظهر','بعد الضهر','الظهر','الضهر','ظهرا']);
const NIGHT = new Set(['بالليل','الليل','ليلا']);
const INVALID_TIME = 'Use a valid time, for example 15:30, 3 pm or الساعة ٣ م.';

function clockTime(match: RegExpMatchArray) {
  const digits = match[1]!, spoken = Number(digits), marker = match[6]?.toLowerCase().replace(/\./g, ''), before = !!match[4];
  if (marker ? spoken < 1 || spoken > 12 : spoken > 23) throw new Error(INVALID_TIME);
  if (before && spoken === 0) throw new Error(INVALID_TIME);
  // "٤ إلا ربع" (a quarter to four) is really 3:45: the rules below look at the real hour, so "٧ إلا ربع" (6:45) is
  // evening like "٦ ونص", and "١٢ إلا ربع الصبح" is 11:45 in the morning. A quarter to one is 12:45.
  const hour = before ? (spoken === 1 ? 12 : spoken - 1) : spoken;
  const minute = before ? 60 - FRACTION[match[5]!]! : match[2] !== undefined ? Number(match[2]) : match[3] ? FRACTION[match[3]]! : 0;
  if (minute > 59) throw new Error(INVALID_TIME);
  let h = hour;
  if (!marker) {
    // Said without am/pm, 1-6 almost always means the afternoon or evening ("الساعة ٣" is 3 pm). Write 03:00,
    // "3 am" or "٣ الصبح" for early morning.
    if (hour >= 1 && hour <= 6 && !(digits.length === 2 && digits.startsWith('0'))) h = hour + 12;
  }
  else if (MORNING.has(marker)) h = hour % 12;
  else if (NIGHT.has(marker)) h = hour === 12 ? 0 : hour <= 4 ? hour : hour + 12; // "٢ بالليل" is 2 am, "١٠ بالليل" 10 pm.
  else if (MIDDAY.has(marker)) h = hour >= 11 ? hour : hour + 12; // "١٢ الظهر" is noon, "٢ الظهر" 2 pm.
  else h = hour % 12 + 12; // pm, م, مساءً, العصر, المغرب.
  return `${String(h).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
}

export function parseCommand(input: string, tasks: Task[], now = new Date()): Command {
  const original = input.trim(), { text, at } = fold(original);
  const slice = (start: number, end = text.length) => original.slice(at[start], at[end]).trim();
  const note = text.match(NOTE);
  if (note) return { kind: 'note', text: slice(note[0].length) };
  const complete = text.match(COMPLETE);
  if (complete) {
    const title = titleKey(text.slice(complete[0].length));
    const matches = tasks.filter(task => !task.done && titleKey(task.title) === title);
    if (matches.length !== 1) throw new Error(matches.length ? 'Several tasks have that title. Complete the intended task from the task list.' : 'No open task matches that exact title.');
    return { kind: 'complete', id: matches[0]!.id, title: matches[0]!.title };
  }
  const add = text.match(ADD);
  if (!add) throw new Error('Try “Add call Ahmed tomorrow at 10:30”, “Complete call Ahmed”, or “Note budget approved”.');
  // The day, the time and how it repeats may come in any order at the end: "tomorrow at 10", "at 10 tomorrow",
  // "every Monday at 7 pm".
  let end = text.length, time: string | null = null, offset: number | null = null, repeat: Repeat | null = null;
  for (let pass = 0; pass < 3; pass++) {
    const head = text.slice(0, end);
    const clock: RegExpMatchArray | null = time === null ? head.match(CLOCK) : null;
    if (clock && clock.index! >= add[0].length - 1) { time = clockTime(clock); end = clock.index!; continue; }
    const every: RegExpMatchArray | null = repeat === null ? head.match(REPEAT) : null;
    if (every && every.index! >= add[0].length - 1) { repeat = readRepeat(every[1]!); end = every.index!; continue; }
    const day: RegExpMatchArray | null = offset === null ? head.match(DAY) : null;
    if (day && day.index! >= add[0].length - 1) { offset = /^(today|اليوم|النهارده|النهاردا|انهارده)$/iu.test(day[1]!) ? 0 : day[1]!.startsWith('بعد') ? 2 : 1; end = day.index!; continue; }
    break;
  }
  let due: string | null = null;
  if (offset !== null) { const date = new Date(now); date.setDate(date.getDate() + offset); due = dayKey(date); }
  const passed = (day: string) => { if (!time) return false; const [hours, minutes] = time.split(':').map(Number); const at = new Date(now); at.setHours(hours!, minutes!, 0, 0); return day === dayKey(now) && at <= now; };
  // A repeating task without a day starts on the first day that fits the rule (the next one if today's time is over).
  if (repeat && !due) { due = firstDue(repeat, dayKey(now)); if (passed(due)) due = nextDue(due, repeat, dayKey(now)); }
  if (time && !due) { const date = new Date(now); const [hours, minutes] = time.split(':').map(Number); date.setHours(hours!, minutes!, 0, 0); if (date <= now) date.setDate(date.getDate()+1); due = dayKey(date); }
  const title = end > add[0].length ? slice(add[0].length, end) : '';
  if (!title || title.length > 500) throw new Error('Use a task title between 1 and 500 characters.');
  const rule = repeat ? normalizeRepeat(repeat, due) : null;
  return { kind: 'add', title, due, time, ...(rule ? { repeat:rule } : {}) };
}
