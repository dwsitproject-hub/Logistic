/*
 * Two-node HA checks for KLIP (the pilot's "run the checks and keep the output", guideline v4). Needs only Node 20+; talks HTTP to the pilot, touches NOTHING in production.
 *
 *   node docs/scripts/ha-check.cjs --fe=http://127.0.0.1:8083 --be1=http://127.0.0.1:15051 --be2=http://127.0.0.1:15052 --email=<pilot user> --password=<pilot password>
 *   node docs/scripts/ha-check.cjs --fe=http://127.0.0.1:8083 --failover=80     (then stop ONE backend: docker stop klip-pilot-be-1)
 *
 * Checks (default mode):
 *   1. both backends: /health/live and /health/ready answer 200
 *   2. both backends serve only the API: `/` and `/api-docs/` are 404 (BACKEND_API_ONLY)
 *   3. the frontend answers HEAD /health with 200 (the ALB health check)
 *   4. sign in through the frontend, then use the session cookie ALONE (no token) on backend 1 AND backend 2: a session made on one node is valid on the other
 *   5. 20 requests through the frontend nginx all succeed
 * Failover mode sends N requests through the frontend, one every 100 ms, and counts the successes: stop one backend while it runs and expect N of N.
 * Not covered here, by hand: a save on one node read on the other (Mailpit and the pages), each job once (Mailpit shows the ETA mail once), DB-session kill.
 *
 * Refuses to run against anything that looks like production (kpndomain.com, energi-up.com, 172.28.80.x), unless you say so twice: --allow-production AND HA_ALLOW_PRODUCTION=yes
 * (the cutover checks of docs/HA-ZONE-B-RUNBOOK.md, section 0d). Against production it still only reads and signs in (one login = one session row and one audit-log entry for that user,
 * and a login per run in the activity log); it never writes business data. Use your own account, never a shared one.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2]] : []; }));
const fe = (args.fe || '').replace(/\/$/, '');
const be1 = (args.be1 || '').replace(/\/$/, '');
const be2 = (args.be2 || '').replace(/\/$/, '');
const email = args.email || process.env.HA_EMAIL || '';
const password = args.password || process.env.HA_PASSWORD || '';

const PRODUCTION = /kpndomain\.com|energi-up\.com|172\.28\.80\.|147\.139\.|8\.215\./i;
const allowProduction = args['allow-production'] !== undefined && process.env.HA_ALLOW_PRODUCTION === 'yes';
// The pilot's own public names (klip-pilot.*, cod-pilot.*) sit under kpndomain.com but are NOT production: they reach the pilot database (klip_pilot) through the pilot ALB rules.
const PILOT_NAME = /^https?:\/\/(klip|cod)-pilot\.kpndomain\.com(:\d+)?(\/|$)/i;
for (const url of [fe, be1, be2].filter(Boolean)) {
  if (PRODUCTION.test(url) && !PILOT_NAME.test(url) && !allowProduction) {
    console.error(`REFUSED: ${url} looks like production. This check is for the pilot; for the cutover checks pass --allow-production AND set HA_ALLOW_PRODUCTION=yes.`);
    process.exit(2);
  }
}
if (allowProduction && [fe, be1, be2].some((url) => url && PRODUCTION.test(url) && !PILOT_NAME.test(url))) console.log('NOTE: running against PRODUCTION (read-only plus one login with your own account).');
if (!fe) { console.error('usage: --fe=<frontend nginx url> [--be1=<url> --be2=<url> --email= --password=] | --failover=<n>'); process.exit(2); }

const results = [];
const check = (name, pass, detail = '') => { results.push(pass); console.log(`  [${pass ? ' OK ' : 'FAIL'}] ${name}${detail ? ' - ' + detail : ''}`); };
const get = async (url, opts = {}) => { try { return await fetch(url, { redirect: 'manual', ...opts }); } catch (e) { return { status: 0, error: e.message, headers: new Headers(), text: async () => '' }; } };

(async () => {
  if (args.failover) {
    const n = Math.max(1, parseInt(args.failover, 10) || 80);
    console.log(`failover: ${n} requests through ${fe}/api/health, 100 ms apart. Stop ONE backend now (docker stop klip-pilot-be-1).`);
    let okCount = 0; const failures = [];
    for (let i = 1; i <= n; i += 1) {
      const res = await get(`${fe}/api/health`);
      if (res.status === 200) okCount += 1; else failures.push(`#${i}:${res.status || res.error}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    console.log(`${okCount} of ${n} succeeded${failures.length ? '; failed: ' + failures.slice(0, 10).join(' ') : ''}`);
    process.exit(okCount === n ? 0 : 1);
  }

  console.log('== 1. backend health');
  for (const [label, base] of [['backend 1', be1], ['backend 2', be2]].filter(([, b]) => b)) {
    const live = await get(`${base}/health/live`); const ready = await get(`${base}/health/ready`);
    check(`${label} /health/live`, live.status === 200, String(live.status || live.error));
    check(`${label} /health/ready`, ready.status === 200, String(ready.status || ready.error));
  }
  console.log('== 2. the backends serve only the API');
  for (const [label, base] of [['backend 1', be1], ['backend 2', be2]].filter(([, b]) => b)) {
    const root = await get(`${base}/`); const docs = await get(`${base}/api-docs/`);
    check(`${label} GET / is 404`, root.status === 404, String(root.status));
    check(`${label} GET /api-docs/ is 404 (BACKEND_API_ONLY)`, docs.status === 404, String(docs.status));
  }
  console.log('== 3. frontend health check');
  const head = await get(`${fe}/health`, { method: 'HEAD' });
  check('HEAD /health is 200', head.status === 200, String(head.status || head.error));

  console.log('== 4. a session made on one node is valid on the other');
  if (!email || !password || !be1 || !be2) {
    console.log('  [SKIP] needs --be1 --be2 --email --password');
  } else {
    const login = await get(`${fe}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const cookies = (login.headers.getSetCookie ? login.headers.getSetCookie() : []).map((c) => c.split(';')[0]).filter((c) => c.startsWith('klip.sid='));
    check('sign-in through the frontend', login.status === 200, String(login.status || login.error));
    check('a klip.sid session cookie was issued', cookies.length > 0);
    if (cookies.length) {
      for (const [label, base] of [['backend 1', be1], ['backend 2', be2]]) {
        const me = await get(`${base}/api/auth/me`, { headers: { Cookie: cookies[0] } });
        check(`${label} accepts the session cookie alone`, me.status === 200, String(me.status || me.error));
      }
    }
  }
  console.log('== 5. 20 requests through the frontend nginx');
  let ok20 = 0; for (let i = 0; i < 20; i += 1) { if ((await get(`${fe}/api/health`)).status === 200) ok20 += 1; }
  check('20 of 20 answered 200', ok20 === 20, `${ok20} of 20`);

  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
