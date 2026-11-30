import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCommand } from '../shared/commands.js';
import type { Task } from '../shared/domain.js';
const task = (fields: Partial<Task>): Task => ({ id:'task_1', kind:'task', title:'Call Ahmed', q:2, done:false, items:[], ...fields });

test('English and Arabic commands handle date rollover, time conversion, and explicit completion', () => {
  const now = new Date(2026, 11, 31, 18, 0);
  assert.deepEqual(parseCommand('Add call Ahmed tomorrow at 10:30', [], now), { kind:'add', title:'call Ahmed', due:'2027-01-01', time:'10:30' });
  assert.deepEqual(parseCommand('أضف اتصل بأحمد بكرة الساعة ٣:٣٠', [], now), { kind:'add', title:'اتصل بأحمد', due:'2027-01-01', time:'15:30' }); // 1-6 without am/pm is afternoon.
  assert.equal((parseCommand('Add review at 12 am', [], now) as {time:string}).time, '00:00');
  assert.equal((parseCommand('Add review at 12 pm', [], now) as {time:string}).time, '12:00');
  assert.deepEqual(parseCommand('Complete Call Ahmed', [task({})]), { kind:'complete', id:'task_1', title:'Call Ahmed' });
  assert.throws(() => parseCommand('Complete Call', [task({})]), /exact title/);
  assert.throws(() => parseCommand('Complete Call Ahmed', [task({}), task({id:'task_2'})]), /Several/);
  assert.throws(() => parseCommand('Add call at 25:99', [], now), /valid time/);
  assert.deepEqual(parseCommand('ملاحظة تم اعتماد الميزانية', []), { kind:'note', text:'تم اعتماد الميزانية' });
});

test('Arabic digits are read as numbers in times but saved exactly as typed', () => {
  const now = new Date(2026, 11, 31, 18, 0);
  // Notes and titles keep the user's digits.
  assert.deepEqual(parseCommand('ملاحظة فاتورة ١٢٣', []), { kind:'note', text:'فاتورة ١٢٣' });
  assert.deepEqual(parseCommand('اضف اتصل بـ ٣ عملاء بكرة الساعة ١٠:٤٥', [], now), { kind:'add', title:'اتصل بـ ٣ عملاء', due:'2027-01-01', time:'10:45' });
  assert.deepEqual(parseCommand('Add pay invoice 42 at ۹', [], now), { kind:'add', title:'pay invoice 42', due:'2027-01-01', time:'09:00' }); // Persian digits.
  // Completing matches the title whichever digits either side uses.
  const clients = task({ title:'اتصل بـ ٣ عملاء' });
  assert.deepEqual(parseCommand('خلصت اتصل بـ ٣ عملاء', [clients]), { kind:'complete', id:'task_1', title:'اتصل بـ ٣ عملاء' });
  assert.deepEqual(parseCommand('خلصت اتصل بـ 3 عملاء', [clients]), { kind:'complete', id:'task_1', title:'اتصل بـ ٣ عملاء' });
  assert.deepEqual(parseCommand('انجز Room 12', [task({ title:'Room ١٢' })]), { kind:'complete', id:'task_1', title:'Room ١٢' });
  assert.throws(() => parseCommand('اضف اجتماع الساعة ٢٥', [], now), /valid time/);
});

test('Arabic times of day: م/ص, الصبح, الظهر, العصر, بالليل, ونص and إلا ربع', () => {
  const now = new Date(2026, 11, 31, 8, 0);
  const at = (command: string) => (parseCommand(command, [], now) as { time:string }).time;
  assert.deepEqual(parseCommand('اضف اجتماع بكرة الساعة ٣ م', [], now), { kind:'add', title:'اجتماع', due:'2027-01-01', time:'15:00' });
  assert.equal(at('اضف اجتماع الساعة ٣م'), '15:00');
  assert.equal(at('اضف اجتماع الساعة ٩ ص'), '09:00');
  assert.equal(at('اضف جيم الساعة ٦ الصبح'), '06:00');
  assert.equal(at('اضف صلاة الساعة ٥ الفجر'), '05:00');
  assert.equal(at('اضف غدا الشغل الساعة ١٢ الظهر'), '12:00');
  assert.equal(at('اضف مكالمة الساعة ٢ الظهر'), '14:00');
  assert.equal(at('اضف زيارة الساعة ٤ العصر'), '16:00');
  assert.equal(at('اضف عشاء الساعة ٨ مساءً'), '20:00');
  assert.equal(at('اضف عشاء الساعة ٨ مساءا'), '20:00');
  assert.equal(at('اضف سهرة الساعة ١٠ بالليل'), '22:00');
  assert.equal(at('اضف طيارة الساعة ٢ بالليل'), '02:00');
  assert.equal(at('اضف تذكير الساعة ١٢ بالليل'), '00:00');
  assert.equal(at('اضف ميعاد الساعة ٣ ونص'), '15:30');
  assert.equal(at('اضف ميعاد الساعة ٣ و ربع'), '15:15');
  assert.equal(at('اضف ميعاد الساعة ١٠ وثلث'), '10:20');
  assert.equal(at('اضف ميعاد الساعة ٤ إلا ربع'), '15:45');
  assert.equal(at('اضف ميعاد الساعة ١ الا ربع'), '12:45');
  // "A quarter to" is judged by the real hour: 6:45 is evening like "٦ ونص"; a quarter to twelve in the morning is 11:45.
  assert.equal(at('اضف ميعاد الساعة ٧ إلا ربع'), '18:45');
  assert.equal(at('اضف ميعاد الساعة ٦ ونص'), '18:30');
  assert.equal(at('اضف ميعاد الساعة ١٢ إلا ربع الصبح'), '11:45');
  assert.equal(at('اضف ميعاد الساعة ١٢ إلا ربع'), '11:45');
  assert.equal(at('اضف سهرة الساعة ١٢ إلا ربع بالليل'), '23:45');
  assert.equal(at('اضف ميعاد الساعة ٨ إلا ثلث م'), '19:40');
  assert.throws(() => parseCommand('اضف ميعاد الساعة 0 الا ربع', [], now), /valid time/);
  assert.equal(at('اضف ميعاد ع الساعة ٧'), '07:00');
  assert.equal(at('اضف ميعاد على الساعة ٥'), '17:00');
  // Without am/pm: 1-6 is afternoon; a leading zero or a 24-hour time is taken as written.
  assert.equal(at('Add call at 3'), '15:00');
  assert.equal(at('Add flight at 03:00'), '03:00');
  assert.equal(at('Add standup at 9:15'), '09:15');
  assert.equal(at('Add review at 18'), '18:00');
  assert.equal(at('Add review at 3 a.m.'), '03:00');
  assert.throws(() => parseCommand('اضف اجتماع الساعة ١٣ م', [], now), /valid time/);
});

test('repeating tasks: every day, week, month or year, on named days, in English and Arabic', () => {
  const now = new Date(2026, 10, 23, 8, 0); // Monday 23 November 2026, 08:00.
  const add = (command: string) => parseCommand(command, [], now) as { title:string; due:string|null; time:string|null; repeat?:unknown };
  assert.deepEqual(add('Add water the plants every day'), { kind:'add', title:'water the plants', due:'2026-11-23', time:null, repeat:{ kind:'daily' } });
  assert.deepEqual(add('اضف اشرب مية كل يوم الساعة ٩ الصبح'), { kind:'add', title:'اشرب مية', due:'2026-11-23', time:'09:00', repeat:{ kind:'daily' } });
  // Today's time is already over, so it starts tomorrow.
  assert.deepEqual(add('اضف اشرب مية يوميًا الساعة ٧ الصبح'), { kind:'add', title:'اشرب مية', due:'2026-11-24', time:'07:00', repeat:{ kind:'daily' } });
  assert.deepEqual(add('Add gym every Monday and Thursday at 7 pm'), { kind:'add', title:'gym', due:'2026-11-23', time:'19:00', repeat:{ kind:'weekly', days:[1, 4] } });
  assert.deepEqual(add('اضف اجتماع الفريق كل يوم حد الساعة ١٠'), { kind:'add', title:'اجتماع الفريق', due:'2026-11-29', time:'10:00', repeat:{ kind:'weekly', days:[0] } });
  assert.deepEqual(add('اضف تمرين كل اتنين وخميس').repeat, { kind:'weekly', days:[1, 4] });
  assert.deepEqual(add('اضف تقرير كل الخميس').repeat, { kind:'weekly', days:[4] });
  assert.deepEqual(add('اضف راجع الإيميل أيام الشغل').repeat, { kind:'weekly', days:[0, 1, 2, 3, 4] });
  assert.deepEqual(add('Add standup on weekdays').repeat, { kind:'weekly', days:[0, 1, 2, 3, 4] });
  assert.deepEqual(add('اضف سقي الزرع كل يومين').repeat, { kind:'daily', every:2 });
  assert.deepEqual(add('اضف تنظيف كل ٣ أيام').repeat, { kind:'daily', every:3 });
  assert.deepEqual(add('Add review every other week').repeat, { kind:'weekly', every:2 });
  assert.deepEqual(add('Add backup every 2 weeks').repeat, { kind:'weekly', every:2 });
  assert.deepEqual(add('اضف دفع الإيجار كل شهر'), { kind:'add', title:'دفع الإيجار', due:'2026-11-23', time:null, repeat:{ kind:'monthly', day:23 } });
  assert.deepEqual(add('Add pay rent monthly tomorrow').repeat, { kind:'monthly', day:24 });
  assert.deepEqual(add('اضف تجديد الرخصة كل سنة').repeat, { kind:'yearly', day:23 });
  assert.deepEqual(add('Add renew passport yearly').repeat, { kind:'yearly', day:23 });
  // Words that merely contain these ones are left alone.
  assert.equal(add('Add call everyday supplier').repeat, undefined);
  assert.equal(add('اضف ميعاد كل الناس').repeat, undefined);
});

test('common Arabic spellings, diacritics and word order are understood', () => {
  const now = new Date(2026, 11, 31, 18, 0);
  for (const tomorrow of ['غدًا', 'غداً', 'غدا', 'بكرة', 'بكره', 'بكرا']) assert.equal((parseCommand(`اضف اتصل بأحمد ${tomorrow}`, [], now) as { due:string }).due, '2027-01-01', tomorrow);
  for (const today of ['اليوم', 'النهاردة', 'النهارده', 'انهارده']) assert.equal((parseCommand(`اضف ابعت العرض ${today}`, [], now) as { due:string }).due, '2026-12-31', today);
  assert.equal((parseCommand('اضف زيارة بعد بكرة', [], now) as { due:string }).due, '2027-01-02');
  // Time before day, and day before time, in both languages.
  assert.deepEqual(parseCommand('Add call mom at 5 tomorrow', [], now), { kind:'add', title:'call mom', due:'2027-01-01', time:'17:00' });
  assert.deepEqual(parseCommand('اضف اجتماع الساعة ١٠ بكرة', [], now), { kind:'add', title:'اجتماع', due:'2027-01-01', time:'10:00' });
  // Hamza, diacritics, tatweel and an invisible right-to-left mark in the command word itself.
  assert.deepEqual(parseCommand('إضافة مهمة مراجعة التقرير', [], now), { kind:'add', title:'مراجعة التقرير', due:null, time:null });
  assert.deepEqual(parseCommand('أَضِفْ مهمّة اتصل', [], now), { kind:'add', title:'اتصل', due:null, time:null });
  assert.deepEqual(parseCommand('‏اضـــف اتصل بأحمد', [], now), { kind:'add', title:'اتصل بأحمد', due:null, time:null });
  // The title keeps exactly what was typed, diacritics included.
  assert.equal((parseCommand('اضف كلِّم أحمد بُكرة', [], now) as { title:string }).title, 'كلِّم أحمد');
  // Completing: the spelling the app's own reminders use (خلّصت), and titles that differ only in hamza/ة/ى/diacritics.
  const tasks = [task({ id:'t1', title:'كلم أحمد' }), task({ id:'t2', title:'مراجعة الميزانية' }), task({ id:'t3', title:'زيارة مستشفى' })];
  assert.equal((parseCommand('خلّصت كلم احمد', tasks) as { id:string }).id, 't1');
  assert.equal((parseCommand('أنجز مراجعه الميزانيه', tasks) as { id:string }).id, 't2');
  assert.equal((parseCommand('خلصت زيارة مستشفي', tasks) as { id:string }).id, 't3');
  assert.equal((parseCommand('خلصت  كلم   أحمد ', tasks) as { id:string }).id, 't1'); // Extra spaces.
  // Notes keep every line.
  assert.deepEqual(parseCommand('ملاحظة السطر الأول\nالسطر الثاني', []), { kind:'note', text:'السطر الأول\nالسطر الثاني' });
  assert.deepEqual(parseCommand('ملاحظه تم', []), { kind:'note', text:'تم' });
  // A "lunch" title is not mistaken for "tomorrow".
  assert.deepEqual(parseCommand('اضف ميعاد الغدا', [], now), { kind:'add', title:'ميعاد الغدا', due:null, time:null });
  assert.throws(() => parseCommand('اضف بكرة', [], now), /title/);
});
