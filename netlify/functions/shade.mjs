// Day shading for the calendar: a start date and one letter per day, passed through
// from a private source. The source's address and key live only in the host's private
// settings. The browser has to send the calendar's passcode, which the database checks.
const DB = 'https://mrlesdznxsemfbpsjilr.supabase.co/rest/v1/rpc/mushi_load';
const KEY = 'sb_publishable_652OyTVOKjEV48-T77r4ww_dApSPHfg';
const env = (k) => globalThis.Netlify?.env?.get(k) ?? process.env[k];
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });

export default async (req) => {
  if (req.method !== 'POST' || !(req.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'bad_request' }, 400);
  const body = await req.json().catch(() => null);
  const pass = body && body.pass;
  if (typeof pass !== 'string' || !pass || pass.length > 200) return json({ error: 'bad_pass' }, 403);
  const src = env('SHADE_URL'), key = env('SHADE_KEY');
  if (!src || !key) return json({ error: 'off' }, 503);
  try {
    const db = await fetch(DB, { method: 'POST', headers: { 'content-type': 'application/json', apikey: KEY, authorization: 'Bearer ' + KEY }, body: JSON.stringify({ p_pass: pass }), signal: AbortSignal.timeout(8000) });
    const who = db.ok ? await db.json() : null;
    if (!who) return json({ error: 'unavailable' }, 502);
    if (!Array.isArray(who.members)) return json({ error: 'bad_pass' }, 403);
    const r = await fetch(src, { headers: { 'x-nights-key': key }, redirect: 'error', signal: AbortSignal.timeout(8000) });
    const d = r.ok ? await r.json() : null;
    if (!d || !/^\d{4}-\d\d-\d\d$/.test(d.from) || !/^[AB-]{1,800}$/.test(d.nights)) return json({ error: 'unavailable' }, 502);
    return json({ from: d.from, nights: d.nights });
  } catch (e) {
    return json({ error: 'unavailable' }, 502);
  }
};

export const config = { path: '/api/shade' };
