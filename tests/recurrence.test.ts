import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeTask, firstDue, nextDue, normalizeRepeat, repeatLabel, WORK_DAYS } from '../shared/recurrence.js';
import type { Task } from '../shared/domain.js';
import { proposedRecord } from '../shared/assistant.js';
import { recordSchema } from '../server/records.js';

test('a repeating task proposed by the assistant is saved with a start date and a clean rule, and syncs', () => {
  const monday = new Date(2026, 10, 23, 9).getTime();
  // "Team meeting every Sunday" with no date: it starts on the next Sunday.
  const meeting = proposedRecord({ type:'add_task', title:'Team meeting', due:null, time:'10:00', targetId:null, priority:2, repeat:{ kind:'weekly', every:null, days:[0] } }, 'm1', monday) as Task;
  assert.equal(meeting.due, '2026-11-29'); assert.deepEqual(meeting.repeat, { kind:'weekly', days:[0] });
  // "Pay rent on the 1st of every month".
  const rent = proposedRecord({ type:'add_task', title:'Pay rent', due:'2026-12-01', time:null, targetId:null, priority:1, repeat:{ kind:'monthly', every:null, days:null } }, 'r1', monday) as Task;
  assert.deepEqual(rent.repeat, { kind:'monthly', day:1 });
  // Without a repeat nothing changes.
  assert.equal('repeat' in (proposedRecord({ type:'add_task', title:'Once', due:null, time:null, targetId:null, priority:null, repeat:null }, 'o1', monday) as Task), false);
  // The server accepts these records, and the next occurrence too, but not a malformed rule.
  assert.ok(recordSchema.safeParse(meeting).success);
  assert.ok(recordSchema.safeParse(completeTask(rent, new Date(2026, 11, 1)).next).success);
  assert.equal(recordSchema.safeParse({ ...meeting, repeat:{ kind:'hourly' } }).success, false);
  assert.equal(recordSchema.safeParse({ ...meeting, repeat:{ kind:'weekly', days:[9] } }).success, false);
});

test('the next date for each kind of repeat', () => {
  const early = '2000-01-01'; // "Today" far in the past, so only the rule itself decides.
  assert.equal(nextDue('2026-11-23', { kind:'daily' }, early), '2026-11-24');
  assert.equal(nextDue('2026-11-23', { kind:'daily', every:3 }, early), '2026-11-26');
  assert.equal(nextDue('2026-11-23', { kind:'weekly' }, early), '2026-11-30'); // Monday to Monday.
  assert.equal(nextDue('2026-11-23', { kind:'weekly', every:2 }, early), '2026-12-07');
  // Chosen weekdays: Sunday and Wednesday.
  assert.equal(nextDue('2026-11-22', { kind:'weekly', days:[0, 3] }, early), '2026-11-25'); // Sun → Wed
  assert.equal(nextDue('2026-11-25', { kind:'weekly', days:[0, 3] }, early), '2026-11-29'); // Wed → Sun
  // Work days, Sunday to Thursday: Thursday goes to Sunday, skipping Friday and Saturday.
  assert.equal(nextDue('2026-11-26', { kind:'weekly', days:WORK_DAYS }, early), '2026-11-29');
  assert.equal(nextDue('2026-11-23', { kind:'weekly', days:WORK_DAYS }, early), '2026-11-24');
  // Every other week on Sunday and Wednesday: after Wednesday, the Sunday two weeks on.
  assert.equal(nextDue('2026-11-25', { kind:'weekly', every:2, days:[0, 3] }, early), '2026-12-06');
  // Monthly on the 31st: the last day of shorter months, then the 31st again.
  const monthly31 = { kind:'monthly' as const, day:31 };
  assert.equal(nextDue('2026-01-31', monthly31, early), '2026-02-28');
  assert.equal(nextDue('2026-02-28', monthly31, early), '2026-03-31');
  assert.equal(nextDue('2026-03-31', monthly31, early), '2026-04-30');
  assert.equal(nextDue('2026-11-23', { kind:'monthly', every:3, day:23 }, early), '2027-02-23');
  // Yearly on 29 February: the 28th in other years, the 29th again in leap years.
  assert.equal(nextDue('2028-02-29', { kind:'yearly', day:29 }, early), '2029-02-28');
  assert.equal(nextDue('2031-02-28', { kind:'yearly', day:29 }, '2000-01-01'), '2032-02-29');
});

test('a task completed late moves to the next date from today, without a trail of missed ones', () => {
  assert.equal(nextDue('2026-11-01', { kind:'daily' }, '2026-11-23'), '2026-11-23');
  assert.equal(nextDue('2026-11-02', { kind:'weekly' }, '2026-11-23'), '2026-11-23'); // Mondays: today is one.
  assert.equal(nextDue('2026-11-02', { kind:'weekly' }, '2026-11-24'), '2026-11-30');
  assert.equal(nextDue('2026-01-15', { kind:'monthly', day:15 }, '2026-11-20'), '2026-12-15');
});

test('completing a repeating task keeps it as done and adds the next one, the same on every device', () => {
  const task:Task = { id:'abc-123', kind:'task', title:'Pay rent', q:1, done:false, items:[{ t:'Transfer', done:true }], due:'2026-11-01', time:'10:00',
    repeat:{ kind:'monthly', day:1 }, checkInAfter:5, checkInDismissedFor:'x', assigneeId:'u1', created:1 };
  const now = new Date(2026, 10, 2, 12);
  const { done, next } = completeTask(task, now);
  assert.equal(done.done, true); assert.equal(done.id, 'abc-123'); assert.equal(done.doneAt, now.getTime());
  assert.ok(next);
  assert.deepEqual({ id:next.id, series:next.series, due:next.due, time:next.time, done:next.done, items:next.items, assigneeId:next.assigneeId },
    { id:'abc-123-2026-12-01', series:'abc-123', due:'2026-12-01', time:'10:00', done:false, items:[{ t:'Transfer', done:false }], assigneeId:'u1' });
  assert.equal(next.checkInAfter, undefined); assert.equal(next.checkInDismissedFor, undefined); assert.equal(next.doneAt, undefined);
  // The same completion on another device (a little later) gives exactly the same next task.
  assert.deepEqual(completeTask(task, new Date(2026, 10, 2, 18)).next, next);
  // The one after that keeps the series, so IDs never grow, and stay valid record IDs.
  const third = completeTask(next, new Date(2026, 11, 1, 9)).next!;
  assert.equal(third.id, 'abc-123-2027-01-01'); assert.equal(third.series, 'abc-123');
  assert.match(third.id, /^[a-zA-Z0-9_-]{1,120}$/);
  const longId = completeTask({ ...task, id:'x'.repeat(120) }, now).next!;
  assert.ok(longId.id.length <= 120);
  // Without a date, or without a repeat, completing just marks it done.
  assert.equal(completeTask({ ...task, due:null }, now).next, null);
  assert.equal(completeTask({ ...task, repeat:null }, now).next, null);
});

test('repeat rules are cleaned up, start on a sensible day, and read naturally in both languages', () => {
  assert.equal(normalizeRepeat({ kind:'hourly' }), null);
  assert.equal(normalizeRepeat(null), null);
  assert.deepEqual(normalizeRepeat({ kind:'weekly', days:[3, 0, 3, 9] }), { kind:'weekly', days:[0, 3] });
  assert.deepEqual(normalizeRepeat({ kind:'monthly' }, '2026-11-30'), { kind:'monthly', day:30 });
  assert.deepEqual(normalizeRepeat({ kind:'daily', every:1 }), { kind:'daily' });
  assert.deepEqual(normalizeRepeat({ kind:'daily', every:0 }), { kind:'daily' });
  assert.equal(firstDue({ kind:'weekly', days:[0] }, '2026-11-23'), '2026-11-29'); // Monday → the next Sunday.
  assert.equal(firstDue({ kind:'weekly', days:[1] }, '2026-11-23'), '2026-11-23'); // Already a Monday.
  assert.equal(firstDue({ kind:'daily' }, '2026-11-23'), '2026-11-23');
  assert.equal(repeatLabel({ kind:'weekly' }, 'en'), 'Weekly');
  assert.equal(repeatLabel({ kind:'daily', every:2 }, 'en'), 'Every 2 days');
  assert.equal(repeatLabel({ kind:'weekly', days:[0, 3] }, 'en'), 'Weekly · Sun, Wed');
  assert.equal(repeatLabel({ kind:'weekly', days:WORK_DAYS }, 'ar'), 'أيام الشغل (الحد–الخميس)');
  assert.equal(repeatLabel({ kind:'monthly' }, 'ar'), 'كل شهر');
  assert.equal(repeatLabel({ kind:'weekly', every:2 }, 'ar'), 'كل أسبوعين');
  assert.equal(repeatLabel({ kind:'daily', every:3 }, 'ar'), 'كل 3 أيام');
});
