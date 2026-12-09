/*
 * WRITE failover check for the KLIP pilot: what happens to POSTs while a backend node is stopped or killed. ha-check.cjs --failover only sends GETs; a POST is the case nginx does
 * NOT repeat on the other node once the first one has received it (docs/nginx/klip-ha.conf.template: proxy_next_upstream, and nginx never resends a POST that reached a server),
 * so a node that dies mid-request can fail that one call. This script measures how many, and proves that no ACKNOWLEDGED write is lost.
 *
 *   node docs/scripts/ha-write-failover.cjs --fe=http://klip-pilot.kpndomain.com --email=<pilot user> --password=<pilot password> [--n=150] [--interval=200]
 *   (then, while it runs:  docker kill klip-pilot-be-1   on the backend host;  later  docker start klip-pilot-be-1  and repeat for be-2, one node at a time)
 *
 * The write is a sign-in (POST /api/auth/login): it inserts a session row, so it is a real database write, it touches no business data, and each answer can be checked afterwards:
 *   every sign-in the server ANSWERED 200 must own a session that is valid when read back (GET /api/auth/me with that cookie only, no token). A 200 whose session cannot be read back
 *   is a LOST ACKNOWLEDGED WRITE and fails the run. A call that failed (502, no answer) is only counted: the client saw the failure, so nothing was promised.
 * Output: counts per outcome, the longest gap between two successes, and the verdict. Exit 0 only when no acknowledged write was lost.
 *
 * Same production guard as ha-check.cjs: the pilot names (klip-pilot.*, cod-pilot.*) and private addresses are fine; anything else that looks like production is refused.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2]] : []; }));
const fe = (args.fe || '').replace(/\/$/, '');
const email = args.email || process.env.HA_EMAIL || '';
const password = args.password || process.env.HA_PASSWORD || '';
const n = Math.max(1, parseInt(args.n, 10) || 150);
const interval = args.interval === undefined ? 200 : Math.max(0, parseInt(args.interval, 10) || 0);

const PRODUCTION = /kpndomain\.com|energi-up\.com|172\.28\.80\.|147\.139\.|8\.215\./i;
const PILOT_NAME = /^https?:\/\/(klip|cod)-pilot\.kpndomain\.com(:\d+)?(\/|$)/i;
if (PRODUCTION.test(fe) && !PILOT_NAME.test(fe)) { console.error(`REFUSED: ${fe} looks like production. This check is for the pilot.`); process.exit(2); }
if (!fe || !email || !password) { console.error('usage: --fe=<frontend url> --email=<pilot user> --password=<pilot password> [--n=150] [--interval=200]'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async () => {
  const t0 = Date.now();
  try {
    const res = await fetch(`${fe}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }), redirect: 'manual' });
    const cookies = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).map((c) => c.split(';')[0]).filter((c) => c.startsWith('klip.sid='));
    return { status: res.status, cookie: cookies[0] || null, ms: Date.now() - t0, at: Date.now() };
  } catch (e) { return { status: 0, error: e.message, ms: Date.now() - t0, at: Date.now() }; }
};

(async () => {
  console.log(`write failover: ${n} sign-ins through ${fe}, ${interval} ms apart. Stop or kill ONE backend now (docker kill klip-pilot-be-1), one node at a time.`);
  const outcomes = {}; const acked = []; let lastOk = null; let longestGap = 0;
  for (let i = 1; i <= n; i += 1) {
    const r = await post();
    const key = r.status === 0 ? `no answer (${r.error})` : String(r.status);
    outcomes[key] = (outcomes[key] || 0) + 1;
    if (r.status === 200 && r.cookie) {
      acked.push(r.cookie);
      if (lastOk !== null) longestGap = Math.max(longestGap, r.at - lastOk);
      lastOk = r.at;
    } else if (r.status !== 200) console.log(`  #${i} ${key} after ${r.ms} ms`);
    await sleep(interval);
  }
  console.log('== read back every acknowledged sign-in (cookie only, no token)');
  let lost = 0;
  for (const cookie of acked) {
    let status = 0;
    for (let attempt = 0; attempt < 4 && status !== 200; attempt += 1) {
      try { status = (await fetch(`${fe}/api/auth/me`, { headers: { Cookie: cookie }, redirect: 'manual' })).status; } catch { status = 0; }
      if (status !== 200) await sleep(1000);
    }
    if (status !== 200) { lost += 1; console.log(`  LOST: a sign-in answered 200 but its session reads back ${status}`); }
  }
  console.log(`outcomes: ${JSON.stringify(outcomes)}`);
  console.log(`acknowledged (200): ${acked.length}; read back valid: ${acked.length - lost}; lost: ${lost}`);
  console.log(`longest gap between two successes: ${longestGap} ms`);
  const failed = n - acked.length;
  console.log(`${failed} of ${n} writes failed visibly (the client saw the error; nothing was promised)`);
  console.log(lost === 0 ? 'RESULT: no acknowledged write was lost' : `RESULT: FAIL, ${lost} acknowledged write(s) lost`);
  process.exit(lost === 0 ? 0 : 1);
})();
