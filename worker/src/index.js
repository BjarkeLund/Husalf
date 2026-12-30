import { DurableObject } from 'cloudflare:workers';
import * as H from './household.js';
import { b64u, createVapid, send, validSubscription } from './push.js';

const CORS = {
  'Access-Control-Allow-Origin': '*', // access is by bearer token, never cookies
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};
const json = (data, status = 200) => Response.json(data, { status, headers: { ...CORS, 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const path = new URL(request.url).pathname;
    if (path === '/') return json({ app: 'husalf', ok: true });
    let body = {};
    if (request.method === 'POST') {
      const text = await request.text();
      if (text.length > 10_000) return json({ error: 'For meget data.' }, 413);
      try { body = JSON.parse(text || '{}'); } catch { body = null; }
      if (!body || typeof body !== 'object') return json({ error: 'Ugyldig forespørgsel.' }, 400);
    }
    const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
    const { status, data } = await env.STORE.getByName('main').handle(`${request.method} ${path}`, token, body);
    return json(data, status);
  },
  async scheduled(event, env) {
    await env.STORE.getByName('main').remind(event.scheduledTime);
  },
};

const MAX_HOUSEHOLDS = 50;
const MAX_DEVICES = 5;
const CODE_DAYS = 7;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 characters, no lookalikes

const randomText = (bytes) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));
const hash = async (text) => b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
function randomCode() {
  let code = '';
  while (code.length < 8) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < 248) code += ALPHABET[byte % 31];
  }
  return code;
}
const weekend = (week) => {
  const day = (offset) => new Date(Date.parse(`${week}T12:00:00Z`) + offset * 86400000)
    .toLocaleDateString('da-DK', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return `${day(5)} – ${day(6)}`;
};

// One object holds everything. It runs one request at a time around storage, so
// each handler reads, changes and writes a household without other awaits between.
export class Store extends DurableObject {
  async handle(route, token, body) {
    try {
      return { status: 200, data: await this.route(route, token, body, Date.now()) };
    } catch (error) {
      if (error instanceof H.UserError) return { status: error.status ?? 400, data: { error: error.message } };
      console.error(route, error.stack);
      return { status: 500, data: { error: 'Noget gik galt på serveren.' } };
    }
  }

  async vapid() {
    return this.ctx.blockConcurrencyWhile(async () => {
      let keys = await this.ctx.storage.get('vapid');
      if (!keys) await this.ctx.storage.put('vapid', (keys = await createVapid()));
      return keys;
    });
  }

  async route(route, token, body, now) {
    const secret = randomText(32);
    const secretHash = await hash(secret);

    if (route === 'POST /create') {
      const h = H.createHousehold(body, now);
      const existing = await this.ctx.storage.list({ prefix: 'h:' });
      if (existing.size >= MAX_HOUSEHOLDS) throw new H.UserError('Serveren har ikke plads til flere husstande.');
      const id = randomText(9);
      h.members[0].tokens.push(secretHash);
      await this.ctx.storage.put(`h:${id}`, h);
      return { token: `${id}.${secret}`, state: H.view(h, 0, now) };
    }

    if (route === 'POST /join') {
      const key = `code:${String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20)}`;
      const code = await this.ctx.storage.get(key);
      if (!code || code.expires < now) throw new H.UserError('Koden er forkert eller udløbet.');
      const h = await this.ctx.storage.get(`h:${code.household}`);
      const m = h.members[code.member];
      m.tokens = [...m.tokens, secretHash].slice(-MAX_DEVICES);
      await this.ctx.storage.delete(key);
      await this.ctx.storage.put(`h:${code.household}`, h);
      return { token: `${code.household}.${secret}`, state: H.view(h, code.member, now) };
    }

    const [id, given = ''] = token.split('.');
    const givenHash = await hash(given);
    const vapid = await this.vapid();
    const h = await this.ctx.storage.get(`h:${id}`);
    const me = h ? h.members.findIndex((m) => m.tokens.includes(givenHash)) : -1;
    if (me < 0) throw Object.assign(new H.UserError('Telefonen er ikke forbundet.'), { status: 401 });

    const mine = h.members[me];
    const name = mine.name;
    const extra = {};
    let notice = null; // sent to the other person

    switch (route) {
      case 'GET /state':
        return { state: H.view(h, me, now), vapidKey: vapid.publicKey };
      case 'POST /check':
        H.setCheck(h, me, body, now);
        break;
      case 'POST /delay': {
        const e = H.delay(h, me, body, now);
        notice = { title: `${name} har udskudt en weekend`, body: `Der gøres ikke rent ${weekend(e.week)}. Resten af planen rykker en uge.` };
        break;
      }
      case 'POST /undo-delay': {
        const e = H.undoDelay(h, me, body, now);
        notice = { title: `${name} har fortrudt en udskydelse`, body: `Der gøres rent ${weekend(e.week)} alligevel. Planen er rykket tilbage.` };
        break;
      }
      case 'POST /exchange': {
        const [a, b] = H.exchange(h, me, body, now, randomText(6));
        if (b) {
          const [yours, theirs] = a.assignee === me ? [a, b] : [b, a];
          notice = { title: `${name} har byttet weekend med dig`, body: `Du har nu ${weekend(yours.week)}. ${name} tager ${weekend(theirs.week)}.` };
        } else if (a.assignee === me) {
          notice = { title: `${name} har givet dig en weekend`, body: `Du har nu ${weekend(a.week)}. Det tæller i jeres balance.` };
        } else {
          notice = { title: `${name} tager en af dine weekender`, body: `Du har fri ${weekend(a.week)}.` };
        }
        break;
      }
      case 'POST /undo-exchange': {
        const entries = H.undoExchange(h, me, body, now);
        notice = { title: `${name} har fortrudt et bytte`, body: `Det gælder ${entries.map((e) => weekend(e.week)).join(' og ')}. Se planen i appen.` };
        break;
      }
      case 'POST /settings': {
        if (body.name !== undefined) mine.name = H.cleanName(body.name);
        if (body.hour !== undefined) {
          if (!Number.isInteger(body.hour) || body.hour < 6 || body.hour > 12) throw new H.UserError('Ugyldigt tidspunkt.');
          mine.hour = body.hour;
        }
        break;
      }
      case 'POST /code': {
        // For the other person's phone, or a new phone for yourself.
        const member = body.member === 0 || body.member === 1 ? body.member : 1 - me;
        const old = await this.ctx.storage.list({ prefix: 'code:' });
        const stale = [...old].filter(([, c]) => c.expires < now || (c.household === id && c.member === member));
        if (stale.length) await this.ctx.storage.delete(stale.map(([key]) => key));
        extra.code = randomCode();
        await this.ctx.storage.put(`code:${extra.code}`, { household: id, member, expires: now + CODE_DAYS * 86400000 });
        return extra;
      }
      case 'POST /subscribe': {
        if (!validSubscription(body.subscription)) throw new H.UserError('Telefonens notifikationer understøttes ikke.');
        const { endpoint, keys } = body.subscription;
        for (const m of h.members) m.subs = m.subs.filter((s) => s.endpoint !== endpoint);
        mine.subs = [...mine.subs, { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }].slice(-MAX_DEVICES);
        break;
      }
      case 'POST /test-push': {
        const sent = await this.push(id, me, { title: 'Notifikationer virker', body: 'Du får besked, når det er din weekend.' });
        if (!sent) throw new H.UserError('Beskeden kunne ikke sendes. Slå notifikationer til igen.');
        return { ok: true };
      }
      case 'POST /leave':
        mine.tokens = mine.tokens.filter((t) => t !== givenHash);
        mine.subs = mine.subs.filter((s) => s.endpoint !== body.endpoint);
        await this.ctx.storage.put(`h:${id}`, h);
        return { ok: true };
      default:
        throw Object.assign(new H.UserError('Findes ikke.'), { status: 404 });
    }

    await this.ctx.storage.put(`h:${id}`, h);
    if (notice) this.ctx.waitUntil(this.push(id, 1 - me, notice));
    return { state: H.view(h, me, now) };
  }

  // Sends to all of a member's devices and drops the ones that no longer exist.
  async push(id, member, message) {
    const vapid = await this.vapid();
    const { subs } = (await this.ctx.storage.get(`h:${id}`)).members[member];
    const results = await Promise.all(subs.map((s) => send(vapid, s, message, this.env.APP_URL)));
    const gone = subs.filter((_, i) => results[i] === 'gone').map((s) => s.endpoint);
    if (gone.length) {
      const h = await this.ctx.storage.get(`h:${id}`);
      h.members[member].subs = h.members[member].subs.filter((s) => !gone.includes(s.endpoint));
      await this.ctx.storage.put(`h:${id}`, h);
    }
    return results.includes('ok');
  }

  async remind(now) {
    const households = await this.ctx.storage.list({ prefix: 'h:' });
    for (const key of households.keys()) {
      const h = await this.ctx.storage.get(key);
      const reminders = H.takeReminders(h, now);
      if (!reminders.length) continue;
      await this.ctx.storage.put(key, h);
      for (const { member, title, body } of reminders) {
        if (await this.push(key.slice(2), member, { title, body })) continue;
        // Nothing got through: let the next hourly run try again.
        const fresh = await this.ctx.storage.get(key);
        fresh.members[member].sent = '';
        await this.ctx.storage.put(key, fresh);
      }
    }
  }
}
