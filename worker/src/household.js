// All rules for turns, delays, exchanges and the balance. No I/O in here.
//
// A "slot" is a turn number. Turns 0,1 belong to one person, 2,3 to the other,
// and so on; even turns focus on the kitchen and odd ones on the bathroom.
// A delay makes a week consume no turn, which pushes all later turns by a week.
// Exchanges and ticks belong to the turn, so they follow it when it is pushed.
import { taskIds } from '../../app/tasks.js';
import { addDays, local } from './dates.js';

export const HORIZON = 16; // weeks ahead that can be seen and changed
export class UserError extends Error {}
const fail = (message) => { throw new UserError(message); };

export function createHousehold({ name, otherName, first, focus }, now) {
  return {
    start: local(now).week,
    base: focus === 'bathroom' ? 1 : 0,
    first: first === 'other' ? 1 : 0,
    members: [name, otherName].map((n) => ({ name: cleanName(n), hour: 9, tokens: [], subs: [], sent: '' })),
    delays: [], // { week, by, at }
    exchanges: [], // { id, by, at, moves: [{ slot, from, to }] }
    slots: {}, // slot -> { checks: [taskId], completedAt }
  };
}

export function cleanName(value) {
  const name = typeof value === 'string' ? value.trim().slice(0, 30) : '';
  return name || fail('Skriv et navn.');
}

export const focusOf = (slot) => (slot % 2 ? 'bathroom' : 'kitchen');
export const ownerOf = (h, slot) => (Math.floor(slot / 2) % 2 ? 1 - h.first : h.first);
const exchangeOf = (h, slot) => h.exchanges.findLast((e) => e.moves.some((m) => m.slot === slot));
export const assigneeOf = (h, slot) =>
  exchangeOf(h, slot)?.moves.find((m) => m.slot === slot).to ?? ownerOf(h, slot);

export function timeline(h, now) {
  const current = local(now).week;
  const until = addDays(current, HORIZON * 7);
  const delays = new Map(h.delays.map((d) => [d.week, d]));
  const entries = [];
  let slot = h.base;
  for (let week = h.start; week <= until; week = addDays(week, 7)) {
    const delay = delays.get(week);
    const entry = { week, slot, focus: focusOf(slot), owner: ownerOf(h, slot), assignee: assigneeOf(h, slot) };
    if (delay) {
      entries.push({ ...entry, status: 'delayed', delayedBy: delay.by });
      continue;
    }
    const { checks = [], completedAt = null } = h.slots[slot] ?? {};
    entries.push({
      ...entry,
      checks,
      completedAt,
      late: completedAt !== null && local(completedAt).week > week,
      status: completedAt !== null ? 'done' : week < current ? 'missed' : 'open',
    });
    slot++;
  }
  return entries;
}

// Weekends someone did, minus the weekends that were theirs in the normal
// rotation. Only counts weekends that are finished or over.
export function balance(h, now) {
  const rows = h.members.map(() => ({ done: 0, planned: 0 }));
  for (const e of timeline(h, now)) {
    if (e.status !== 'done' && e.status !== 'missed') continue;
    rows[e.owner].planned++;
    if (e.status === 'done') rows[e.assignee].done++;
  }
  return rows.map((r) => ({ ...r, score: r.done - r.planned }));
}

const entryForSlot = (h, slot, now) =>
  timeline(h, now).find((e) => e.slot === slot && e.status !== 'delayed') ?? fail('Weekenden findes ikke.');

function openEntry(h, slot, now) {
  const e = entryForSlot(h, slot, now);
  if (e.status !== 'open') fail('Weekenden er allerede færdig eller overstået.');
  return e;
}

export function setCheck(h, me, { slot, task, done }, now) {
  const e = entryForSlot(h, slot, now);
  if (e.assignee !== me) fail('Det er ikke din weekend.');
  if (e.week > local(now).week) fail('Weekenden er ikke begyndt endnu.');
  const all = taskIds(e.focus);
  if (!all.includes(task)) fail('Punktet findes ikke længere. Genindlæs appen.');
  const checks = new Set(e.checks);
  if (done) checks.add(task); else checks.delete(task);
  const complete = all.every((id) => checks.has(id));
  h.slots[slot] = { checks: [...checks], completedAt: complete ? e.completedAt ?? now : null };
}

export function delay(h, me, { week }, now) {
  const e = timeline(h, now).find((x) => x.week === week);
  if (!e || e.status !== 'open') fail('Den weekend kan ikke udskydes.');
  if (e.assignee !== me) fail('Du kan kun udskyde dine egne weekender.');
  h.delays.push({ week, by: me, at: now });
  return e;
}

export function undoDelay(h, me, { week }, now) {
  const d = h.delays.find((x) => x.week === week);
  if (!d || d.by !== me || week < local(now).week) fail('Udskydelsen kan ikke fortrydes.');
  h.delays = h.delays.filter((x) => x !== d);
  return timeline(h, now).find((x) => x.week === week);
}

// Without withSlot: the weekend moves to the other person (give or take).
// With withSlot: the two weekends trade places.
export function exchange(h, me, { slot, withSlot }, now, id) {
  const a = openEntry(h, slot, now);
  const moves = [{ slot, from: a.assignee, to: 1 - a.assignee }];
  const entries = [a];
  if (withSlot !== undefined && withSlot !== null) {
    const b = openEntry(h, withSlot, now);
    if (b.assignee === a.assignee) fail('Vælg en weekend fra hver person.');
    moves.push({ slot: withSlot, from: b.assignee, to: a.assignee });
    entries.push(b);
  }
  h.exchanges.push({ id, by: me, at: now, moves });
  return entries;
}

export function canUndoExchange(h, me, ex, entries) {
  return ex.by === me && ex.moves.every((m) =>
    exchangeOf(h, m.slot) === ex && entries.some((e) => e.slot === m.slot && e.status === 'open'));
}

export function undoExchange(h, me, { id }, now) {
  const ex = h.exchanges.find((e) => e.id === id);
  const entries = timeline(h, now);
  if (!ex || !canUndoExchange(h, me, ex, entries)) fail('Byttet kan ikke fortrydes længere.');
  h.exchanges = h.exchanges.filter((e) => e !== ex);
  return ex.moves.map((m) => entries.find((e) => e.slot === m.slot && e.status === 'open'));
}

export function view(h, me, now) {
  const entries = timeline(h, now).map((e) => {
    const ex = e.status === 'delayed' ? null : exchangeOf(h, e.slot);
    return { ...e, exchange: ex ? { id: ex.id, canUndo: false } : null };
  });
  for (const e of entries) {
    if (e.exchange) {
      e.exchange.canUndo = canUndoExchange(h, me, h.exchanges.find((x) => x.id === e.exchange.id), entries);
    }
  }
  return {
    me,
    currentWeek: local(now).week,
    members: h.members.map((m) => ({ name: m.name, hour: m.hour, linked: m.tokens.length > 0, push: m.subs.length > 0 })),
    entries,
    balance: balance(h, now),
  };
}

const FOCUS_NAME = { kitchen: 'køkkenet', bathroom: 'badeværelset' };

// Reminders due right now. Marks them as sent on the household, so each person
// gets at most one a day even if the hourly job runs late or twice.
export function takeReminders(h, now) {
  const { date, hour, weekday, week } = local(now);
  if (![0, 4, 5, 6].includes(weekday)) return [];
  const e = timeline(h, now).find((x) => x.week === week);
  if (!e || e.status !== 'open') return [];
  const m = h.members[e.assignee];
  if (m.sent === date || hour < m.hour || hour >= m.hour + 3 || !m.subs.length) return [];
  m.sent = date;
  const focus = FOCUS_NAME[e.focus];
  const all = taskIds(e.focus);
  const left = all.filter((id) => !e.checks.includes(id)).length;
  const status = left === all.length ? 'Du er ikke gået i gang endnu.' : `Du mangler ${left} af ${all.length} punkter.`;
  const message = {
    0: ['Det er din rengøringsweekend', `I denne weekend er fokus på ${focus}.`],
    4: ['Weekendens rengøring venter', `Fokus er på ${focus}. ${status}`],
    5: ['Husk rengøringen i dag', `Fokus er på ${focus}. ${status}`],
    6: ['Sidste dag til rengøringen', `Fokus er på ${focus}. ${status}`],
  }[weekday];
  return [{ member: e.assignee, title: message[0], body: message[1] }];
}
