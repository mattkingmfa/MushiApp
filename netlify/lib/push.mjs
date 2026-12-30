// Notifications for call and meetup requests. The words are fixed here: code names, the
// day and the time, never typed text. What gets sent is worked out from the request as it
// stands in the database, so a caller can only say "look at this request", not what to say.
import { sendNotification, generateVAPIDKeys } from 'web-push';
import { getStore } from '@netlify/blobs';

const DB = 'https://mrlesdznxsemfbpsjilr.supabase.co/rest/v1/rpc/mushi_load';
const KEY = 'sb_publishable_652OyTVOKjEV48-T77r4ww_dApSPHfg';
const ZONE = 'America/Los_Angeles', QUIET_FROM = 20, QUIET_TO = 8;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PUSH_HOSTS = /^(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;

// ---- storage: one small document, written compare-and-set ----
let backing = null, send = (sub, text, opt) => sendNotification(sub, text, opt), clock = () => Date.now();
export const testWith = (o) => { if (o.store) backing = o.store; if (o.send) send = o.send; if (o.clock) clock = o.clock; };
const store = () => backing || getStore({ name: 'push', consistency: 'strong' });
async function read(name, start) {
  const s = store();
  let e = await s.getWithMetadata(name, { type: 'json' });
  if (!e) { await s.setJSON(name, start(), { onlyIfNew: true }); e = await s.getWithMetadata(name, { type: 'json' }); }
  return e;
}
const blank = () => ({ subs: [], sent: {}, queue: [] });
async function change(fn) {
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await read('state', blank);
    const out = fn(data);
    const w = await store().setJSON('state', data, { onlyIfMatch: etag });
    if (w.modified) return out;
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
  }
  throw new Error('busy');
}
const keys = async () => (await read('keys', () => generateVAPIDKeys())).data;

// ---- time ----
const local = (now) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
export const hourNow = () => +local(clock()).hour;
const today = () => { const p = local(clock()); return `${p.year}-${p.month}-${p.day}`; };
const quiet = () => hourNow() >= QUIET_FROM || hourNow() < QUIET_TO;
const hm = (m) => `${(Math.floor(m / 60) + 11) % 12 + 1}:${String(m % 60).padStart(2, '0')}`, ap = (m) => (Math.floor(m / 60) % 24 < 12 ? 'AM' : 'PM');
const when = (r) => {
  const d = new Date(r.day + 'T00:00:00Z'), a = r.start_min, b = r.end_min;
  return `${WD[d.getUTCDay()]}, ${MO[d.getUTCMonth()]} ${d.getUTCDate()}, ${hm(a)}${ap(a) === ap(b) ? '' : ' ' + ap(a)} – ${hm(b)} ${ap(b)}`;
};

// ---- sending ----
async function deliver(list) {               // list of { sub, msg }; returns how many went out
  if (!list.length) return 0;
  const k = await keys(), dead = [];
  const opt = { vapidDetails: { subject: 'https://mushiapp.netlify.app', publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 43200, urgency: 'high', timeout: 8000 };
  const ok = await Promise.all(list.map(({ sub, msg }) => send(sub, JSON.stringify(msg), opt).then(() => 1, (e) => {
    if (e && (e.statusCode === 404 || e.statusCode === 410)) dead.push(sub.endpoint); else console.log('push failed', e && e.statusCode);
    return 0;
  })));
  if (dead.length) await change((d) => { d.subs = d.subs.filter((s) => !dead.includes(s.sub.endpoint)); });
  return ok.reduce((a, b) => a + b, 0);
}
const toSlot = (subs, slot, msg) => subs.filter((s) => s.slot === slot).map((s) => ({ sub: s.sub, msg }));

function wording(r, from, again) {
  const kind = r.kind === 'call' ? 'a call' : 'a meetup';
  if (r.status === 'pending') return again ? `${from} suggested another time` : `${from} is asking for ${kind}`;
  if (r.status === 'agreed') return `${from} agreed! It’s a plan`;
  if (r.status === 'declined') return `${from} can’t make it`;
  return `${from} called off the ${r.kind === 'call' ? 'call' : 'meetup'}`;
}
async function event(snap, id) {
  const r = (snap.requests || []).find((x) => x.id === id);
  if (!r) return 'none';
  const to = r.status === 'pending' ? 3 - r.proposed_by : r.notify;
  if (to !== 1 && to !== 2) return 'none';
  const from = (snap.members.find((m) => m.slot === 3 - to) || {}).name || 'Your friend';
  const mark = [r.status, r.proposed_by, r.kind, r.day, r.start_min, r.end_min].join('|');
  const out = await change((d) => {
    const seen = d.sent[id];
    if (seen && seen.mark === mark) return null;                 // already told, or already waiting
    const waiting = d.queue.filter((q) => q.id === id);
    d.queue = d.queue.filter((q) => q.id !== id);                // newer news replaces what was waiting
    d.sent[id] = { mark, day: r.day };
    for (const k of Object.keys(d.sent)) if (d.sent[k].day < today()) delete d.sent[k];
    if (r.status === 'cancelled' && waiting.some((q) => q.first)) return null;   // asked and called off overnight: say nothing
    const msg = { title: wording(r, from, !!seen), body: when(r), day: r.day, tag: id };
    if (quiet()) { d.queue.push({ id, to, day: r.day, msg, first: !seen }); return 'waiting'; }
    return { list: toSlot(d.subs, to, msg) };
  });
  if (!out) return 'none';
  if (out === 'waiting') return 'waiting';
  return (await deliver(out.list)) ? 'sent' : 'off';
}
// Runs in the morning: sends whatever was held overnight.
export async function morning() {
  if (hourNow() !== QUIET_TO) return 0;
  const list = await change((d) => { const q = d.queue.filter((x) => x.day >= today()); d.queue = []; return q.flatMap((x) => toSlot(d.subs, x.to, x.msg)); });
  return deliver(list);
}

// ---- the address the calendar talks to ----
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
function goodSub(s) {
  try {
    const u = new URL(s.endpoint), k = s.keys || {}, b = /^[A-Za-z0-9_-]+=*$/;
    if (u.protocol !== 'https:' || u.port || !PUSH_HOSTS.test(u.hostname) || s.endpoint.length > 1000) return null;
    if (!b.test(k.p256dh) || !b.test(k.auth) || k.p256dh.length > 120 || k.auth.length > 40) return null;
    return { endpoint: s.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } };
  } catch (e) { return null; }
}
export async function handler(req) {
  try {
    if (req.method !== 'POST' || !(req.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'bad_request' }, 400);
    const b = await req.json().catch(() => null);
    if (!b || typeof b.pass !== 'string' || !b.pass || b.pass.length > 200) return json({ error: 'bad_pass' }, 403);
    const db = await fetch(DB, { method: 'POST', headers: { 'content-type': 'application/json', apikey: KEY, authorization: 'Bearer ' + KEY }, body: JSON.stringify({ p_pass: b.pass }), signal: AbortSignal.timeout(8000) });
    const snap = db.ok ? await db.json() : null;
    if (!snap) return json({ error: 'unavailable' }, 502);
    if (!Array.isArray(snap.members)) return json({ error: 'bad_pass' }, 403);

    if (b.action === 'key') return json({ key: (await keys()).publicKey });
    if (b.action === 'event') return json({ result: await event(snap, String(b.id || '')) });
    if (b.action === 'on') {
      const sub = goodSub(b.sub);
      if (!sub || (b.slot !== 1 && b.slot !== 2)) return json({ error: 'invalid' }, 400);
      await change((d) => { d.subs = d.subs.filter((s) => s.sub.endpoint !== sub.endpoint).concat({ slot: b.slot, sub }).slice(-12); });
      return json({ ok: true });
    }
    if (b.action === 'off') { await change((d) => { d.subs = d.subs.filter((s) => s.sub.endpoint !== b.endpoint); }); return json({ ok: true }); }
    // After a passcode change, every other device has to come back with the new passcode.
    if (b.action === 'only') { await change((d) => { d.subs = d.subs.filter((s) => s.sub.endpoint === b.endpoint); }); return json({ ok: true }); }
    if (b.action === 'test') {
      const s = (await read('state', blank)).data.subs.find((x) => x.sub.endpoint === b.endpoint);
      if (!s) return json({ error: 'off' }, 404);
      return json({ sent: await deliver([{ sub: s.sub, msg: { title: 'It works!', body: 'This is how requests will show up.', tag: 'test' } }]) });
    }
    return json({ error: 'bad_request' }, 400);
  } catch (e) {
    console.log('push error', e && e.message);
    return json({ error: 'unavailable' }, 502);
  }
}
