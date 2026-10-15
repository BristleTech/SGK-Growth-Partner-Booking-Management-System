#!/usr/bin/env node
/* Phase 12 — load test (development only; T1 targets). Uses autocannon (dev dependency of apps/api).
 * Usage: OTP_TEST_OUTBOX_FILE=… ADMIN_EMAIL=… ADMIN_PASSWORD=… ADMIN_TOTP_SECRET_FILE=… node tools/load-test.js <scenario> [seconds]
 * Scenarios: availability | booking | reception | admin | mixed */
const path = require('node:path');
const fs = require('node:fs');
const autocannon = require(path.join(__dirname, '../node_modules/autocannon'));
const { authenticator } = require(path.join(__dirname, '../node_modules/otplib'));
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, url, body, jar = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (Object.keys(jar).length) { headers.Cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '); headers['X-CSRF-Token'] = jar.sgk_csrf || ''; }
  const r = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: j, jar };
}
async function partner(mobile) {
  const jar = {};
  for (let i = 0; i < 3; i++) {
    const r = await call('POST', '/api/v1/auth/gp/request-otp', { mobile }, jar);
    if (r.status === 200 || r.status === 201) {
      await sleep(300);
      const line = fs.readFileSync(process.env.OTP_TEST_OUTBOX_FILE, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${mobile} `));
      const v = await call('POST', '/api/v1/auth/gp/verify-otp', { challengeId: r.body.challengeId, code: line.split(' ')[1] }, jar);
      if (v.status === 200) return jar;
    }
    await sleep(61_000);
  }
  throw new Error(`login failed for ${mobile}`);
}
async function admin() {
  const jar = {};
  await call('POST', '/api/v1/auth/staff/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }, jar);
  const secret = fs.readFileSync(process.env.ADMIN_TOTP_SECRET_FILE, 'utf8').trim();
  const r = await call('POST', '/api/v1/auth/staff/second-factor', { code: authenticator.generate(secret) }, jar);
  if (r.status !== 200) throw new Error(`admin login ${r.status}`);
  return jar;
}
async function reception(adm) {
  const email = `load.rec.${Date.now()}@sgk.local`; const password = `Load-${Date.now()}-pw`;
  await call('POST', '/api/v1/admin/staff', { fullName: 'Load Reception', email, role: 'RECEPTION', password }, adm);
  const jar = {}; await call('POST', '/api/v1/auth/staff/login', { email, password }, jar); return jar;
}
const cookie = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const ist = (d = 0) => new Date(Date.now() + 5.5 * 3_600_000 + d * 86_400_000).toISOString().slice(0, 10);

function run(title, opts) {
  return new Promise((resolve) => {
    autocannon({ url: BASE, ...opts }, (err, res) => {
      if (err) throw err;
      const out = { scenario: title, connections: opts.connections, seconds: opts.duration, requests: res.requests.total, rps: Math.round(res.requests.average),
        p50: res.latency.p50, p95: res.latency.p97_5 !== undefined ? undefined : undefined, p90: res.latency.p90, p97_5: res.latency.p97_5, p99: res.latency.p99, max: res.latency.max,
        non2xx: res.non2xx, errors: res.errors, timeouts: res.timeouts };
      resolve(out);
    });
  });
}
/** autocannon reports p90/p97.5/p99; p95 is interpolated between p90 and p97.5 (conservative: uses p97.5 as the upper bound). */
const p95 = (o) => Math.round(o.p90 + (o.p97_5 - o.p90) * (5 / 7.5));

(async () => {
  const scenario = process.argv[2]; const secs = Number(process.argv[3] || 60);
  const mobiles = ['9811122233', '9822233344', '9833344455', '9844455566', '9855566677'];
  const results = [];
  if (scenario === 'availability' || scenario === 'mixed') {
    const jars = []; for (const m of mobiles) jars.push(await partner(m));
    const month = ist().slice(0, 7);
    const reqs = jars.flatMap((j) => [
      { method: 'GET', path: `/api/v1/availability/calendar?month=${month}`, headers: { cookie: cookie(j) } },
      { method: 'GET', path: `/api/v1/availability?date=${ist(2)}`, headers: { cookie: cookie(j) } },
    ]);
    results.push(await run('availability (calendar + day grid)', { connections: 50, duration: scenario === 'mixed' ? secs : secs, requests: reqs }));
  }
  if (scenario === 'reception' || scenario === 'admin' || scenario === 'mixed') {
    const adm = await admin();
    if (scenario !== 'admin') {
      const rec = await reception(adm);
      results.push(await run('reception (board + search)', { connections: 10, duration: secs, requests: [
        { method: 'GET', path: '/api/v1/reception/today', headers: { cookie: cookie(rec) } },
        { method: 'GET', path: '/api/v1/reception/bookings/search?q=Dev', headers: { cookie: cookie(rec) } },
      ] }));
    }
    if (scenario !== 'reception') {
      results.push(await run('admin (reports 366 days + audit pages)', { connections: 5, duration: secs, requests: [
        { method: 'GET', path: `/api/v1/admin/reports/bookings?from=${ist(-365)}&to=${ist(0)}`, headers: { cookie: cookie(adm) } },
        { method: 'GET', path: `/api/v1/admin/reports/utilisation?from=${ist(-365)}&to=${ist(0)}`, headers: { cookie: cookie(adm) } },
        { method: 'GET', path: '/api/v1/admin/audit?page=3', headers: { cookie: cookie(adm) } },
        { method: 'GET', path: '/api/v1/admin/dashboard', headers: { cookie: cookie(adm) } },
      ] }));
    }
  }
  for (const r of results) console.log(JSON.stringify({ ...r, p95: p95(r) }));
})().catch((e) => { console.error(e); process.exit(1); });
