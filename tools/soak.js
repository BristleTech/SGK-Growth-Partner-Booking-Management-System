#!/usr/bin/env node
/* Phase 12 — 30-minute mixed-load soak in ONE process (development/staging only). Every minute it appends a JSON
 * line with per-group latency (p50/p95/max), errors, API/worker memory, database connections and the notification
 * backlog, so results survive an interruption. Usage (env as tools/load-scenarios.js):
 *   node tools/soak.js <seconds> <outFile> [baseUrl]   — load: 10 availability users, 3 Reception, 1 Admin */
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require(path.join(__dirname, '../node_modules/pg'));
const { authenticator } = require(path.join(__dirname, '../node_modules/otplib'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ist = (d = 0) => new Date(Date.now() + 5.5 * 3600e3 + d * 864e5).toISOString().slice(0, 10);
function client(base) {
  const jar = {};
  let renew = null;
  const call = async (method, url, body, retried = false) => {
    const t = performance.now();
    try {
      const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'X-CSRF-Token': jar.sgk_csrf || '' }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text();
      for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      let json = null; try { json = JSON.parse(text); } catch { /* */ }
      if (r.status === 401 && !url.startsWith('/api/v1/auth/') && !retried) {   // behave like the website (D-08)
        renew = renew || call('POST', '/api/v1/auth/refresh', undefined, true).finally(() => { renew = null; });
        if ((await renew).status === 200) { renewals++; return call(method, url, body, true); }
      }
      return { status: r.status, body: json, ms: performance.now() - t };
    } catch (e) { return { status: 0, body: String(e), ms: performance.now() - t }; }
  };
  return { call };
}
const rss = (p) => { try { const [pid, kb] = execSync(`ps -eo pid,rss,args | grep -E "${p}" | grep -v grep | head -1`).toString().trim().split(/\s+/); return { pid: Number(pid), rssMb: Math.round(Number(kb) / 1024) }; } catch { return null; } };
let renewals = 0;
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
(async () => {
  const [secs, out, base = 'http://localhost:4000'] = [Number(process.argv[2]), process.argv[3], process.argv[4]];
  const partners = [];
  for (const m of ['9811122233', '9822233344', '9833344455', '9844455566', '9855566677']) {
    const c = client(base); const r = await c.call('POST', '/api/v1/auth/gp/request-otp', { mobile: m }); await sleep(250);
    const code = fs.readFileSync(process.env.OTP_TEST_OUTBOX_FILE, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${m} `)).split(' ')[1];
    const v = await c.call('POST', '/api/v1/auth/gp/verify-otp', { challengeId: r.body.challengeId, code }); if (v.status !== 200) throw new Error(`partner login ${m}`); partners.push(c);
  }
  const adm = client(base); await adm.call('POST', '/api/v1/auth/staff/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  if ((await adm.call('POST', '/api/v1/auth/staff/second-factor', { code: authenticator.generate(fs.readFileSync(process.env.ADMIN_TOTP_SECRET_FILE, 'utf8').trim()) })).status !== 200) throw new Error('admin login');
  const email = `soak.rec.${Date.now()}@sgk.local`; const password = `Soak-${Date.now()}-pw`;
  await adm.call('POST', '/api/v1/admin/staff', { fullName: 'Soak Reception', email, role: 'RECEPTION', password });
  const recs = []; for (let i = 0; i < 3; i++) { const c = client(base); await c.call('POST', '/api/v1/auth/staff/login', { email, password }); recs.push(c); }
  const groups = {
    availability: { ws: Array.from({ length: 10 }, (_, i) => partners[i % 5]), urls: [`/api/v1/availability/calendar?month=${ist(0).slice(0, 7)}`, `/api/v1/availability?date=${ist(2)}`] },
    reception: { ws: recs, urls: ['/api/v1/reception/today', '/api/v1/reception/bookings/search?q=Dev'] },
    admin: { ws: [adm], urls: [`/api/v1/admin/reports/bookings?from=${ist(-365)}&to=${ist(0)}`, '/api/v1/admin/audit?page=2', '/api/v1/admin/dashboard', '/api/v1/admin/system/health'] },
  };
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const bucket = () => Object.fromEntries(Object.keys(groups).map((g) => [g, { lat: [], errors: 0, codes: {} }]));
  let cur = bucket(); const end = Date.now() + secs * 1000; let minute = 0; let maxConns = 0;
  const loops = Object.entries(groups).flatMap(([g, { ws, urls }]) => ws.map(async (c, i) => {
    let n = i; while (Date.now() < end) { const r = await c.call('GET', urls[n % urls.length]); cur[g].lat.push(r.ms); if (r.status !== 200) { cur[g].errors++; cur[g].codes[r.status] = (cur[g].codes[r.status] || 0) + 1; } n++; }
  }));
  const sampler = (async () => {
    while (Date.now() < end) {
      for (let k = 0; k < 2 && Date.now() < end; k++) { await sleep(30_000); maxConns = Math.max(maxConns, Number((await db.query(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()`)).rows[0].n)); }
      minute++; const b = cur; cur = bucket();
      const q = async (s) => Number((await db.query(s)).rows[0].n);
      fs.appendFileSync(out, JSON.stringify({ minute, t: new Date().toISOString(), api: rss('node dist/src/main.js'), worker: rss('node dist/src/worker.js'),
        dbConnectionsMax: maxConns, sessionRenewals: renewals, lockWaits: await q(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`),
        backlog: { queued: await q(`SELECT count(*) AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:backlog:%' AND status = 'QUEUED'`),
          sent: await q(`SELECT count(*) AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:backlog:%' AND status = 'SENT'`),
          failed: await q(`SELECT count(*) AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:backlog:%' AND status = 'FAILED'`) },
        groups: Object.fromEntries(Object.entries(b).map(([g, v]) => [g, { requests: v.lat.length, errors: v.errors, codes: v.codes, p50: pct(v.lat, 0.5), p95: pct(v.lat, 0.95), max: pct(v.lat, 1) }])) }) + '\n');
      maxConns = 0;
    }
  })();
  await Promise.all([...loops, sampler]); await db.end();
  fs.appendFileSync(out, JSON.stringify({ done: true, t: new Date().toISOString() }) + '\n');
})().catch((e) => { fs.appendFileSync(process.argv[3], JSON.stringify({ fatal: String(e && e.stack || e) }) + '\n'); process.exit(1); });
