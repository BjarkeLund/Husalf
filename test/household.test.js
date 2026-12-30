import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../worker/src/household.js';
import { local } from '../worker/src/dates.js';
import { taskIds } from '../app/tasks.js';

const at = (text) => Date.parse(text);
const WED = at('2026-12-30T12:00:00Z'); // week of Monday 2026-12-28
const W = ['2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01'];
const make = (over = {}) => H.createHousehold({ name: 'A', otherName: 'B', first: 'me', focus: 'kitchen', ...over }, WED);
const plan = (h, now = WED) => H.timeline(h, now).slice(0, 6).map((e) =>
  e.status === 'delayed' ? '-' : 'AB'[e.assignee] + e.focus[0]).join(' ');
const finish = (h, me, slot, now) => {
  for (const task of taskIds(H.focusOf(slot))) H.setCheck(h, me, { slot, task, done: true }, now);
};
const scores = (h, now) => H.balance(h, now).map((b) => b.score);

test('task ids are unique', () => {
  for (const f of ['kitchen', 'bathroom']) assert.equal(new Set(taskIds(f)).size, taskIds(f).length);
});

test('two weekends each, kitchen then bathroom', () => {
  assert.equal(plan(make()), 'Ak Ab Bk Bb Ak Ab');
  assert.equal(plan(make({ first: 'other', focus: 'bathroom' })), 'Bb Ak Ab Bk Bb Ak');
});

test('weeks follow Danish time, including summer time', () => {
  assert.equal(local(at('2027-01-03T22:59:00Z')).week, '2026-12-28');
  assert.equal(local(at('2027-01-03T23:00:00Z')).week, '2027-01-04');
  assert.equal(local(at('2027-07-04T22:00:00Z')).week, '2027-07-05');
});

test('delay pushes everything a week and keeps ticks; undo restores', () => {
  const h = make();
  H.setCheck(h, 0, { slot: 0, task: 'k-komfur', done: true }, WED);
  H.delay(h, 0, { week: W[0] }, WED);
  assert.equal(plan(h), '- Ak Ab Bk Bb Ak');
  assert.deepEqual(H.timeline(h, WED)[1].checks, ['k-komfur']);
  assert.throws(() => H.undoDelay(h, 1, { week: W[0] }, WED), H.UserError);
  H.undoDelay(h, 0, { week: W[0] }, WED);
  assert.equal(plan(h), 'Ak Ab Bk Bb Ak Ab');
  assert.throws(() => H.delay(h, 0, { week: W[2] }, WED), H.UserError);
});

test('delay costs nothing in the balance', () => {
  const h = make();
  H.delay(h, 0, { week: W[0] }, WED);
  assert.deepEqual(scores(h, at('2027-01-05T12:00:00Z')), [0, 0]);
});

test('giving a weekend away counts once it is done', () => {
  const h = make();
  H.exchange(h, 0, { slot: 0 }, WED, 'x');
  assert.equal(plan(h), 'Bk Ab Bk Bb Ak Ab');
  assert.deepEqual(scores(h, WED), [0, 0]);
  assert.throws(() => H.setCheck(h, 0, { slot: 0, task: 'k-komfur', done: true }, WED), H.UserError);
  finish(h, 1, 0, WED);
  assert.deepEqual(scores(h, WED), [-1, 1]);
  assert.throws(() => H.undoExchange(h, 0, { id: 'x' }, WED), H.UserError);
});

test('taking one back evens the balance', () => {
  const h = make();
  H.exchange(h, 0, { slot: 0 }, WED, 'x');
  H.exchange(h, 0, { slot: 2 }, WED, 'y');
  finish(h, 1, 0, WED);
  finish(h, 0, 1, at('2027-01-09T12:00:00Z'));
  finish(h, 0, 2, at('2027-01-16T12:00:00Z'));
  assert.deepEqual(scores(h, at('2027-01-16T12:00:00Z')), [0, 0]);
});

test('swapping two weekends, undo, and the exchange follows a delay', () => {
  const h = make();
  H.exchange(h, 0, { slot: 0, withSlot: 2 }, WED, 'x');
  assert.equal(plan(h), 'Bk Ab Ak Bb Ak Ab');
  H.delay(h, 0, { week: W[1] }, WED);
  assert.equal(plan(h), 'Bk - Ab Ak Bb Ak');
  assert.throws(() => H.undoExchange(h, 1, { id: 'x' }, WED), H.UserError);
  H.undoExchange(h, 0, { id: 'x' }, WED);
  assert.equal(plan(h), 'Ak - Ab Bk Bb Ak');
  assert.throws(() => H.exchange(h, 0, { slot: 0, withSlot: 1 }, WED, 'z'), H.UserError);
});

test('missed weekend is logged, then can be finished late', () => {
  const h = make();
  const monday = at('2027-01-04T12:00:00Z');
  assert.equal(H.timeline(h, monday)[0].status, 'missed');
  assert.deepEqual(scores(h, monday), [-1, 0]);
  assert.throws(() => H.delay(h, 0, { week: W[0] }, monday), H.UserError);
  finish(h, 0, 0, monday);
  const e = H.timeline(h, monday)[0];
  assert.deepEqual([e.status, e.late, e.completedAt], ['done', true, monday]);
  assert.deepEqual(scores(h, monday), [0, 0]);
  H.setCheck(h, 0, { slot: 0, task: 'k-komfur', done: false }, monday);
  assert.equal(H.timeline(h, monday)[0].status, 'missed');
});

test('cannot tick a future weekend or an unknown task', () => {
  const h = make();
  assert.throws(() => H.setCheck(h, 0, { slot: 1, task: 'k-komfur', done: true }, WED), H.UserError);
  assert.throws(() => H.setCheck(h, 0, { slot: 0, task: 'fb-spejl', done: true }, WED), H.UserError);
});

test('reminders: right person, days and hour, once a day, stop when done', () => {
  const h = make();
  h.members.forEach((m) => m.subs.push({}));
  const sent = [];
  for (let t = at('2026-12-28T00:00:00Z'); t < at('2027-01-25T00:00:00Z'); t += 3600000) {
    if (t === at('2027-01-09T12:00:00Z')) finish(h, 0, 1, t); // done on Saturday of week two
    for (const r of H.takeReminders(h, t)) sent.push(`${new Date(t).toISOString().slice(5, 13)} ${'AB'[r.member]}`);
  }
  assert.deepEqual(sent, [
    '12-28T08 A', '01-01T08 A', '01-02T08 A', '01-03T08 A',
    '01-04T08 A', '01-08T08 A', '01-09T08 A',
    '01-11T08 B', '01-15T08 B', '01-16T08 B', '01-17T08 B',
    '01-18T08 B', '01-22T08 B', '01-23T08 B', '01-24T08 B',
  ]);
});

test('no reminders in a delayed week, and they follow an exchange', () => {
  const friday = at('2027-01-01T08:00:00Z');
  const delayed = make();
  delayed.members.forEach((m) => m.subs.push({}));
  H.delay(delayed, 0, { week: W[0] }, WED);
  assert.deepEqual(H.takeReminders(delayed, friday), []);
  const given = make();
  given.members.forEach((m) => m.subs.push({}));
  H.exchange(given, 0, { slot: 0 }, WED, 'x');
  assert.equal(H.takeReminders(given, friday)[0].member, 1);
});
