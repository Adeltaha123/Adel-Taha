import assert from 'node:assert/strict';
import { test } from 'node:test';
import { briefingFor, briefingSettings } from '../shared/briefing.js';
import type { Task } from '../shared/domain.js';

const task = (id:string, fields:Partial<Task> = {}):Task => ({ id, kind:'task', title:id, q:2, done:false, items:[], ...fields });
const morning = new Date(2026, 10, 23, 8, 0).getTime(), day = '2026-11-23';

test('the briefing names the day\'s count, the first timed task, the most important one, overdue and clashes', () => {
  const tasks = [
    task('Call Ahmed', { due:day, time:'10:00' }),
    task('Send the offer', { due:day, q:1 }),
    task('Team meeting', { due:day, time:'10:30' }),
    task('Pay the bill', { due:'2026-11-20' }),
    task('Done already', { due:day, done:true }),
    task('Next week', { due:'2026-11-30' }),
  ];
  const en = briefingFor(tasks, day, 'en', 'Mohamed Tamer', morning);
  assert.equal(en.title, 'Good morning, Mohamed ☀️');
  assert.deepEqual(en.lines, [
    '📋 3 tasks today',
    '⏰ First at 10:00: “Call Ahmed”',
    '⭐ Most important: “Send the offer”',
    '⚠️ 1 overdue from before',
    '🔁 Two times are close together — worth a look',
  ]);
  assert.deepEqual({ today:en.today, overdue:en.overdue, clashes:en.clashes }, { today:3, overdue:1, clashes:1 });
  assert.equal(en.body, en.lines.join('\n'));
  const ar = briefingFor(tasks, day, 'ar', 'محمد', morning);
  assert.equal(ar.title, 'صباح الخير يا محمد ☀️');
  assert.deepEqual(ar.lines, ['📋 النهاردة عندك 3 مهام', '⏰ أولها الساعة 10:00: «Call Ahmed»', '⭐ الأهم: «Send the offer»', '⚠️ مهمة متأخرة من قبل', '🔁 ميعادين قريبين من بعض — راجعهم']);
});

test('quiet days, one task, and an overdue urgent task first', () => {
  assert.deepEqual(briefingFor([], day, 'ar', '', morning).lines, ['يومك فاضي النهاردة 🌿 وقت حلو تخطط للي جاي.']);
  assert.deepEqual(briefingFor([task('Later', { due:'2026-12-01' })], day, 'en', '', morning).lines, ['Nothing due today 🌿 A good day to plan ahead.']);
  // One timed task is both the first and the most important: it is named once.
  assert.deepEqual(briefingFor([task('Dentist', { due:day, time:'09:00', q:1 })], day, 'ar', '', morning).lines, ['📋 النهاردة عندك مهمة واحدة', '⏰ أولها الساعة 09:00: «Dentist»']);
  // An urgent overdue task is the most important, even with nothing due today.
  assert.deepEqual(briefingFor([task('Renew licence', { due:'2026-11-01', q:1 })], day, 'en', '', morning).lines, ['⭐ Most important: “Renew licence”', '⚠️ 1 overdue from before']);
  // Long titles are shortened.
  assert.match(briefingFor([task('x'.repeat(200), { due:day, time:'08:30' })], day, 'en', '', morning).lines[1]!, /^⏰ First at 08:30: “x{59}…”$/);
});

test('briefing settings fall back to on at 08:00 for anything missing or malformed', () => {
  assert.deepEqual(briefingSettings(undefined), { on:true, time:'08:00', review:true });
  assert.deepEqual(briefingSettings({ on:false, time:'06:30', review:false }), { on:false, time:'06:30', review:false });
  assert.deepEqual(briefingSettings({ on:'yes', time:'25:00', review:'no' }), { on:true, time:'08:00', review:true });
});
