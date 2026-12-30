import { API } from './config.js';
import { sectionsFor, taskIds } from './tasks.js';

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'checked' || key === 'value' || key === 'disabled' || key === 'selected') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const store = {
  get: (key) => JSON.parse(localStorage.getItem(`husalf-${key}`) ?? 'null'),
  set: (key, value) => localStorage.setItem(`husalf-${key}`, JSON.stringify(value)),
  clear: () => ['token', 'state', 'vapid'].forEach((key) => localStorage.removeItem(`husalf-${key}`)),
};
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4500);
}

const FOCUS = { kitchen: 'Køkkenfokus', bathroom: 'Badeværelsesfokus' };
const day = (week, offset, options) => {
  const d = new Date(`${week}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toLocaleDateString('da-DK', { timeZone: 'UTC', ...options });
};
function dates(week) {
  const month = (o) => day(week, o, { month: 'short' }).replace('.', '');
  const number = (o) => day(week, o, { day: 'numeric' });
  return month(5) === month(6) ? `${number(5)}–${number(6)} ${month(6)}` : `${number(5)} ${month(5)} – ${number(6)} ${month(6)}`;
}
const stamp = (time) => new Date(time).toLocaleString('da-DK', { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const owns = (name) => (/[sxz]$/i.test(name) ? `${name}'` : `${name}s`);

// ---------- state and server ----------
let token = store.get('token');
let state = store.get('state');
let tab = 'weekend';
let openSlot = null; // an earlier weekend opened from the history
let justTicked = null;
let offline = false;
let skipInstall = false;

async function api(path, body) {
  let response;
  try {
    response = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Ingen forbindelse. Prøv igen om lidt.');
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && token) {
    token = state = null;
    store.clear();
    render();
  }
  if (!response.ok) throw new Error(data.error ?? 'Noget gik galt. Prøv igen.');
  return data;
}
function accept(data) {
  if (data.token) store.set('token', (token = data.token));
  if (data.vapidKey) store.set('vapid', data.vapidKey);
  if (data.state) store.set('state', (state = data.state));
}
// Runs a server action from a button, then shows the result.
async function act(button, path, body, done) {
  if (button) button.disabled = true;
  try {
    accept(await api(path, body));
    if ($('sheet').open) $('sheet').close();
    render();
    if (done) toast(done);
    return true;
  } catch (error) {
    toast(error.message);
    if (button) button.disabled = false;
    return false;
  }
}

let pending = 0; // ticks not yet saved
let queue = Promise.resolve();
async function refresh() {
  if (!token || pending) return;
  try {
    const data = await api('/state');
    if (pending) return;
    accept(data);
    offline = false;
  } catch {
    offline = true;
  }
  render();
}

function tick(entry, task, done) {
  if (!done && entry.status === 'done' &&
      !confirm('Weekenden er logget som færdig. Vil du fjerne fluebenet og åbne den igen?')) return render();
  entry.checks = done ? [...entry.checks, task] : entry.checks.filter((id) => id !== task);
  justTicked = done ? task : null;
  pending++;
  render();
  justTicked = null;
  // One at a time and in order, so quick taps can't overwrite each other.
  queue = queue.then(async () => {
    let failed = null;
    let data = null;
    try { data = await api('/check', { slot: entry.slot, task, done }); } catch (error) { failed = error; }
    pending--;
    if (failed) {
      toast(`Ikke gemt. ${failed.message}`);
      return refresh();
    }
    if (pending) return;
    const wasDone = entry.status === 'done';
    accept(data);
    render();
    if (!wasDone && state.entries.find((e) => e.slot === entry.slot && e.status === 'done')) {
      toast('Færdig! Weekenden er logget.');
      scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}

// ---------- notifications ----------
const ua = navigator.userAgent;
const isIos = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushOn = () => pushSupported && Notification.permission === 'granted' && state.members[state.me].push;

async function subscribe() {
  const key = store.get('vapid') ?? (accept(await api('/state')), store.get('vapid'));
  const registration = await navigator.serviceWorker.ready;
  const bytes = Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  let subscription = await registration.pushManager.getSubscription();
  const current = subscription?.options.applicationServerKey;
  if (current && String(new Uint8Array(current)) !== String(bytes)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  accept(await api('/subscribe', { subscription: subscription.toJSON() }));
}
async function enablePush(event) {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    // Must be the first await: iOS only asks in direct response to a tap.
    if ((await Notification.requestPermission()) !== 'granted') {
      throw new Error('Notifikationer er slået fra. Tillad dem for Husalf i Indstillinger.');
    }
    await subscribe();
    await api('/test-push', {});
    toast('Slået til. Du får en testbesked nu.');
  } catch (error) {
    toast(error.message);
  }
  render();
}
function pushCard() {
  if (pushOn()) return null;
  if (!pushSupported) {
    return h('div', { class: 'card pad small soft' }, isIos && !installed
      ? 'Føj appen til hjemmeskærmen for at få notifikationer.'
      : 'Denne browser understøtter ikke notifikationer. På iPhone kræver det iOS 16.4 eller nyere.');
  }
  return h('div', { class: 'card pad stack' },
    h('p', {}, 'Få besked mandag, fredag, lørdag og søndag, når det er din weekend.'),
    h('button', { class: 'primary', onclick: enablePush }, 'Slå notifikationer til'));
}

// ---------- first run ----------
function installView() {
  return [
    h('h1', {}, 'Læg Husalf på hjemmeskærmen'),
    h('p', { class: 'lead' }, 'Det er nødvendigt på iPhone for at få notifikationer.'),
    h('div', { class: 'card pad', style: 'margin:20px 0' }, h('ol', { class: 'steps' },
      h('li', {}, 'Åbn siden i Safari, og tryk på Del-knappen.'),
      h('li', {}, 'Vælg "Føj til hjemmeskærm".'),
      h('li', {}, 'Åbn Husalf fra hjemmeskærmen, og fortsæt dér.'))),
    h('button', { class: 'outline', onclick: () => { skipInstall = true; render(); } }, 'Fortsæt i browseren'),
  ];
}
const field = (label, props) => h('label', { class: 'field' }, label, h('input', { autocomplete: 'off', ...props }));
const choice = (legend, name, options) => h('fieldset', {}, h('legend', {}, legend), h('div', { class: 'choice' },
  options.map(([value, text], i) => h('label', {},
    h('input', { type: 'radio', name, value, checked: i === 0 }), h('span', { 'data-value': value }, text)))));

function welcomeView() {
  const submit = (path) => (event) => {
    event.preventDefault();
    act(event.submitter, path, Object.fromEntries(new FormData(event.target)));
  };
  const setup = h('form', { class: 'stack', onsubmit: submit('/create') },
    field('Dit navn', { name: 'name', required: true, maxlength: 30 }),
    field('Din roommates navn', { name: 'otherName', required: true, maxlength: 30 }),
    choice('Hvem har denne weekend?', 'first', [['me', 'Mig'], ['other', 'Min roommate']]),
    choice('Hvad er fokus i denne weekend?', 'focus', [['kitchen', 'Køkken (1. weekend)'], ['bathroom', 'Badeværelse (2. weekend)']]),
    h('button', { class: 'primary' }, 'Opret plan'));
  return [
    h('h1', {}, 'Husalf'),
    h('p', { class: 'lead' }, 'Rengøring på skift, to weekender ad gangen.'),
    h('h2', {}, 'Har du fået en kode?'),
    h('form', { class: 'stack', onsubmit: submit('/join') },
      field('Kode fra din roommate', { name: 'code', class: 'code', required: true, maxlength: 12, autocapitalize: 'characters', spellcheck: 'false' }),
      h('button', { class: 'primary' }, 'Forbind')),
    h('h2', {}, 'Eller start en ny plan'),
    setup,
  ];
}

// ---------- weekend ----------
function wall(entry) {
  const count = taskIds(entry.focus).length;
  const done = taskIds(entry.focus).filter((id) => entry.checks.includes(id)).length;
  return [
    h('div', { class: 'wall', 'aria-hidden': 'true' }, sectionsFor(entry.focus).map((s, i) =>
      s.groups.flatMap((g) => g.items).map(({ id }) => h('i', {
        class: [i === 0 && 'focus', entry.checks.includes(id) && 'on', id === justTicked && 'just'].filter(Boolean).join(' '),
      })))),
    h('p', { class: 'small soft' }, entry.completedAt
      ? `Færdig ${stamp(entry.completedAt)}${entry.late ? ' (efter weekenden)' : ''}`
      : `${done} af ${count} punkter klaret`),
  ];
}
const checklist = (entry) => sectionsFor(entry.focus).map((section, i) => h('section', { class: i === 0 && 'is-focus' },
  h('h2', {}, section.title),
  h('div', { class: 'card' }, section.groups.map((g) => [
    g.title && h('h3', {}, g.title),
    g.items.map(({ id, text }) => h('label', { class: 'task' },
      h('input', {
        type: 'checkbox', id: `t-${id}`, checked: entry.checks.includes(id),
        onchange: (event) => tick(entry, id, event.target.checked),
      }),
      h('span', {}, text))),
  ]))));

function weekendView() {
  const { entries, me, members, currentWeek } = state;
  const other = members[1 - me].name;

  const old = openSlot !== null && entries.find((e) => e.slot === openSlot && e.week < currentWeek && e.status !== 'delayed');
  if (old) {
    return h('div', { 'data-focus': old.focus },
      h('button', { class: 'outline', style: 'width:auto;margin-bottom:20px', onclick: () => { openSlot = null; render(); } }, 'Tilbage'),
      h('h1', {}, `Weekenden ${dates(old.week)}`),
      h('p', { class: 'lead' }, FOCUS[old.focus]), wall(old), checklist(old));
  }

  const now = entries.find((e) => e.week === currentWeek);
  const mine = now.status !== 'delayed' && now.assignee === me;
  const next = entries.find((e) => e.week > currentWeek && e.assignee === me && e.status !== 'delayed');
  const missed = entries.filter((e) => e.status === 'missed' && e.assignee === me).at(-1);
  const title = now.status === 'delayed' ? 'Ingen rengøring i denne weekend' : mine ? 'Det er din weekend' : `Det er ${owns(members[now.assignee].name)} weekend`;
  return h('div', { 'data-focus': now.focus },
    h('h1', {}, title),
    h('p', { class: 'lead' }, now.status === 'delayed'
      ? `${dates(now.week)}. ${now.delayedBy === me ? 'Du' : other} har udskudt den en uge.`
      : `${FOCUS[now.focus]}, ${dates(now.week)}`),
    now.status !== 'delayed' && wall(now),
    h('div', { class: 'stack', style: 'margin-top:20px' },
      missed && h('div', { class: 'card pad stack' },
        h('p', {}, `Du mangler at afslutte weekenden ${dates(missed.week)}.`),
        h('button', { class: 'outline', onclick: () => { openSlot = missed.slot; render(); scrollTo(0, 0); } }, 'Gør den færdig')),
      !members[1 - me].linked && h('div', { class: 'card pad stack' },
        h('p', {}, `${owns(other)} telefon er ikke forbundet endnu.`),
        h('button', { class: 'outline', onclick: (e) => showCode(e.currentTarget, 1 - me) }, 'Lav en kode')),
      pushCard()),
    mine ? checklist(now) : next && h('div', { 'data-focus': next.focus },
      h('h2', {}, 'Din næste weekend'),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'chip' }),
        h('span', { class: 'grow' }, h('b', {}, dates(next.week)), h('span', { class: 'small soft' }, FOCUS[next.focus]))))));
}

// ---------- plan ----------
function balanceCard() {
  const { me, members, balance } = state;
  const text = ({ score }) => (score === 0 ? 'Lige' : `${Math.abs(score)} ${score > 0 ? 'foran' : 'bagud'}`);
  return h('div', { class: 'card balance' }, [me, 1 - me].map((i) => h('div', {},
    h('b', {}, i === me ? 'Du' : members[i].name),
    h('strong', {}, text(balance[i])),
    h('span', { class: 'small soft' }, `${balance[i].done} klaret, ${balance[i].planned} i turnus`))));
}
function planView() {
  const { entries, me, members, currentWeek } = state;
  return [
    h('h1', {}, 'Plan'),
    h('p', { class: 'lead' }, 'Tryk på en weekend for at udskyde eller bytte.'),
    h('h2', {}, 'Balance'),
    balanceCard(),
    h('p', { class: 'small soft', style: 'margin-top:8px' }, 'Klarede weekender minus dem, der oprindeligt var ens egne.'),
    h('h2', {}, 'Kommende weekender'),
    h('div', { class: 'card' }, entries.filter((e) => e.week >= currentWeek).map((e) => {
      const delayed = e.status === 'delayed';
      const note = e.status === 'done' ? 'Færdig' : e.exchange && !delayed ? 'Byttet' : e.week === currentWeek ? 'Nu' : '';
      return h('button', { class: 'row', 'data-focus': e.focus, onclick: () => weekendSheet(e) },
        h('span', { class: `chip ${delayed ? 'off' : ''}` }),
        h('span', { class: 'grow' },
          h('b', {}, delayed ? 'Udskudt' : e.assignee === me ? 'Dig' : members[e.assignee].name),
          h('span', { class: 'small soft' }, delayed ? dates(e.week) : `${dates(e.week)}, ${FOCUS[e.focus].toLowerCase()}`)),
        h('span', { class: 'tag' }, note));
    })),
  ];
}
function sheet(...content) {
  $('sheet').replaceChildren(h('div', { class: 'stack' }, content,
    h('button', { class: 'outline', onclick: () => $('sheet').close() }, 'Luk')));
  if (!$('sheet').open) $('sheet').showModal();
}
function weekendSheet(e) {
  const { me, members, entries } = state;
  const other = members[1 - me].name;
  const mine = e.assignee === me;
  const button = (text, path, body, done) => h('button', { onclick: (ev) => act(ev.currentTarget, path, body, done) }, text);
  const head = h('h2', {}, `Weekenden ${dates(e.week)}`);
  if (e.status === 'delayed') {
    return sheet(head, h('p', {}, `${e.delayedBy === me ? 'Du' : other} har udskudt den en uge.`),
      e.delayedBy === me && button('Fortryd udskydelsen', '/undo-delay', { week: e.week }, 'Planen er rykket tilbage.'));
  }
  const who = h('p', {}, `${mine ? 'Din' : owns(other)} weekend med ${FOCUS[e.focus].toLowerCase()}.`);
  if (e.status !== 'open') return sheet(head, who, h('p', { class: 'soft' }, 'Den er færdig og kan ikke flyttes.'));
  const theirs = entries.filter((x) => x.status === 'open' && x.assignee !== me);
  sheet(head, who,
    e.exchange?.canUndo && button('Fortryd byttet', '/undo-exchange', { id: e.exchange.id }, 'Byttet er fortrudt.'),
    mine && button('Udskyd en uge', '/delay', { week: e.week }, 'Udskudt. Resten af planen er rykket en uge.'),
    mine && theirs.length > 0 && h('button', { onclick: () => sheet(head,
      h('p', {}, `Hvilken af ${owns(other)} weekender vil du tage i stedet?`),
      h('div', { class: 'card' }, theirs.map((t) => h('button', {
        class: 'row', 'data-focus': t.focus,
        onclick: (ev) => act(ev.currentTarget, '/exchange', { slot: e.slot, withSlot: t.slot }, `Byttet. ${other} får besked.`),
      }, h('span', { class: 'chip' }), h('span', { class: 'grow' }, h('b', {}, dates(t.week)), h('span', { class: 'small soft' }, FOCUS[t.focus])))))) },
    `Byt med en af ${owns(other)} weekender`),
    mine
      ? button(`Giv den til ${other}`, '/exchange', { slot: e.slot }, `${other} har den nu og får besked.`)
      : button('Tag denne weekend', '/exchange', { slot: e.slot }, `Den er din nu. ${other} får besked.`),
    h('p', { class: 'small soft' }, mine
      ? `Giver du den væk, kommer ${other} en weekend foran i balancen, når den er klaret. Det gælder med det samme.`
      : 'Du kommer en weekend foran i balancen, når den er klaret.'));
}

// ---------- history ----------
function historyView() {
  const { entries, me, members, currentWeek } = state;
  const past = entries.filter((e) => e.week < currentWeek || e.status === 'done').reverse();
  return [
    h('h1', {}, 'Historik'),
    past.length === 0 && h('p', { class: 'lead' }, 'Når en weekend er færdig eller overstået, står den her.'),
    past.length > 0 && h('div', { class: 'card', style: 'margin-top:20px' }, past.map((e) => {
      const canOpen = e.week < currentWeek && e.assignee === me && e.status !== 'delayed';
      const who = e.assignee === me ? 'Dig' : members[e.assignee].name;
      const covered = e.assignee !== e.owner && e.status !== 'delayed' ? ` for ${e.owner === me ? 'dig' : members[e.owner].name}` : '';
      const detail = e.status === 'done' ? `Færdig ${stamp(e.completedAt)}`
        : e.status === 'missed' ? `${taskIds(e.focus).filter((id) => e.checks.includes(id)).length} af ${taskIds(e.focus).length} punkter klaret`
          : `Udskudt af ${e.delayedBy === me ? 'dig' : members[e.delayedBy].name}`;
      return h(canOpen ? 'button' : 'div', {
        class: 'row', 'data-focus': e.focus,
        onclick: canOpen && (() => { openSlot = e.slot; tab = 'weekend'; render(); scrollTo(0, 0); }),
      },
      h('span', { class: `chip ${e.status === 'done' ? '' : 'off'}` }),
      h('span', { class: 'grow' }, h('b', {}, e.status === 'delayed' ? dates(e.week) : `${dates(e.week)}, ${who}${covered}`), h('span', { class: 'small soft' }, detail)),
      h('span', { class: `tag ${e.status === 'missed' ? 'bad' : ''}` }, e.status === 'missed' ? 'Misset' : e.late ? 'Sent' : ''));
    })),
  ];
}

// ---------- settings ----------
async function showCode(button, member) {
  button.disabled = true;
  try {
    const { code } = await api('/code', { member });
    const link = location.origin + location.pathname;
    const pretty = `${code.slice(0, 4)}-${code.slice(4)}`;
    const text = `Åbn ${link} i Safari, føj den til hjemmeskærmen, åbn appen derfra, og skriv koden ${pretty}`;
    sheet(h('h2', {}, `Kode til ${member === state.me ? 'din nye telefon' : state.members[member].name}`),
      h('p', { class: 'code' }, pretty),
      h('p', { class: 'soft' }, 'Koden virker én gang og udløber om 7 dage. Den skal skrives i appen på den anden telefon, efter at den er føjet til hjemmeskærmen.'),
      navigator.share && h('button', { class: 'primary', onclick: () => navigator.share({ text }).catch(() => {}) }, 'Send koden'));
  } catch (error) {
    toast(error.message);
  }
  button.disabled = false;
}
function settingsView() {
  const { me, members } = state;
  const other = members[1 - me];
  return [
    h('h1', {}, 'Indstillinger'),
    h('h2', {}, 'Notifikationer'),
    h('div', { class: 'stack' },
      pushCard() ?? h('button', { onclick: (e) => act(e.currentTarget, '/test-push', {}, 'Testbesked sendt.') }, 'Send en testbesked'),
      h('label', { class: 'field' }, 'Tidspunkt om morgenen',
        h('select', { onchange: (e) => act(null, '/settings', { hour: Number(e.target.value) }, 'Gemt.') },
          [6, 7, 8, 9, 10, 11, 12].map((n) => h('option', { value: n, selected: n === members[me].hour }, `Kl. ${n}`))))),
    h('h2', {}, 'Dig'),
    h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); act(e.submitter, '/settings', { name: e.target.elements.name.value }, 'Gemt.'); } },
      field('Navn', { name: 'name', value: members[me].name, required: true, maxlength: 30 }),
      h('button', {}, 'Gem navn')),
    h('h2', {}, 'Telefoner'),
    h('div', { class: 'stack' },
      h('p', { class: 'soft' }, other.linked ? `${other.name} er forbundet.` : `${other.name} er ikke forbundet endnu.`),
      h('button', { onclick: (e) => showCode(e.currentTarget, 1 - me) }, `Lav kode til ${other.name}`),
      h('button', { onclick: (e) => showCode(e.currentTarget, me) }, 'Lav kode til min nye telefon'),
      h('button', { class: 'danger', onclick: leave }, 'Afbryd denne telefon')),
  ];
}
async function leave(event) {
  if (!confirm('Vil du afbryde denne telefon? Du skal bruge en ny kode fra din roommate for at komme ind igen.')) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    await api('/leave', { endpoint: subscription?.endpoint });
    await subscription?.unsubscribe();
    token = state = null;
    store.clear();
    tab = 'weekend';
    render();
  } catch (error) {
    toast(error.message);
    button.disabled = false;
  }
}

// ---------- render ----------
const TABS = { weekend: ['Weekend', weekendView], plan: ['Plan', planView], history: ['Historik', historyView], settings: ['Mere', settingsView] };

function render() {
  const focused = document.activeElement?.id;
  const ready = token && state;
  const content = ready ? TABS[tab][1]()
    : token ? h('p', { class: 'lead' }, offline ? 'Ingen forbindelse. Åbn appen igen, når du er online.' : 'Henter planen…')
      : isIos && !installed && !skipInstall ? installView() : welcomeView();
  $('main').replaceChildren(...[
    ready && offline && h('p', { class: 'small soft', style: 'margin-bottom:12px' }, 'Offline. Viser den senest hentede plan.'),
    content,
  ].flat(Infinity).filter(Boolean));
  $('tabs').hidden = !ready;
  $('tabs').replaceChildren(...Object.entries(TABS).map(([key, [label]]) => h('button', {
    'aria-current': key === tab ? 'page' : undefined,
    onclick: () => { tab = key; openSlot = null; render(); scrollTo(0, 0); },
  }, label)));
  if (focused?.startsWith('t-')) $(focused)?.focus({ preventScroll: true });
}

$('sheet').addEventListener('click', (event) => { if (event.target === $('sheet')) $('sheet').close(); });
document.addEventListener('visibilitychange', () => {
  // Leave a half-typed form alone.
  if (!document.hidden && !/INPUT|SELECT/.test(document.activeElement?.tagName ?? '')) refresh();
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
refresh().then(() => {
  // iOS sometimes replaces a subscription, so send the current one on each start.
  if (token && pushSupported && Notification.permission === 'granted') return subscribe().then(render);
}).catch(() => {});
