#!/usr/bin/env node
/* Phase 12 — approved load scenarios (T1), measured per request by the client itself (not autocannon's estimate).
 * Development/staging only. Usage:
 *   OTP_TEST_OUTBOX_FILE=… ADMIN_EMAIL=… ADMIN_PASSWORD=… ADMIN_TOTP_SECRET_FILE=… \
 *   node tools/load-scenarios.js <booking|reception|admin|availability> [workers] [seconds] [baseUrl]
 * booking: each worker = one Growth Partner doing hold → submit (mobiles from LOAD_PARTNER_MOBILES, comma-separated). */
const fs = require('node:fs');
const path = require('node:path');
const { authenticator } = require(path.join(__dirname, '../node_modules/otplib'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ist = (d = 0) => new Date(Date.now() + 5.5 * 3600e3 + d * 864e5).toISOString().slice(0, 10);

function client(base) {
  const jar = {};
  const call = async (method, url, body) => {
    const headers = { 'Content-Type': 'application/json', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'X-CSRF-Token': jar.sgk_csrf || '' };
    const t = performance.now();
    const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    const ms = performance.now() - t;
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, body: json, ms };
  };
  return { jar, call };
}
async function partnerLogin(base, mobile) {
  const c = client(base);
  const r = await c.call('POST', '/api/v1/auth/gp/request-otp', { mobile });
  if (r.status >= 300) throw new Error(`OTP request ${mobile}: ${r.status} ${JSON.stringify(r.body)}`);
  await sleep(250);
  const line = fs.readFileSync(process.env.OTP_TEST_OUTBOX_FILE, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${mobile} `));
  const v = await c.call('POST', '/api/v1/auth/gp/verify-otp', { challengeId: r.body.challengeId, code: line.split(' ')[1] });
  if (v.status !== 200) throw new Error(`OTP verify ${mobile}: ${v.status}`);
  return c;
}
async function adminLogin(base) {
  const c = client(base);
  await c.call('POST', '/api/v1/auth/staff/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  const v = await c.call('POST', '/api/v1/auth/staff/second-factor', { code: authenticator.generate(fs.readFileSync(process.env.ADMIN_TOTP_SECRET_FILE, 'utf8').trim()) });
  if (v.status !== 200) throw new Error(`admin login ${v.status}`);
  return c;
}
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
const summary = (name, lat, bad, secs) => ({ name, requests: lat.length, rps: Math.round(lat.length / secs), errors: bad, p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: pct(lat, 1) });

async function loop(workers, secs, fn) {
  const end = Date.now() + secs * 1000;
  await Promise.all(workers.map(async (w, i) => { let n = i; while (Date.now() < end) { await fn(w, n); n++; } }));
}

(async () => {
  const [scenario, wArg, sArg, baseArg] = process.argv.slice(2);
  const workers = Number(wArg || 10); const secs = Number(sArg || 60); const base = baseArg || 'http://localhost:4000';
  const out = { scenario, base, workers, seconds: secs, at: new Date().toISOString(), results: [] };
  if (scenario === 'booking') {
    const mobiles = (process.env.LOAD_PARTNER_MOBILES || '').split(',').filter(Boolean).slice(0, workers);
    if (mobiles.length < workers) throw new Error(`need ${workers} partner mobiles in LOAD_PARTNER_MOBILES`);
    const cs = []; for (const m of mobiles) cs.push(await partnerLogin(base, m));
    const day = process.env.LOAD_BOOKING_DATE || ist(3);
    const cabins = ['CAB-LOTUS', 'CAB-NANDI', 'CAB-VAJRA', 'CAB-AAKASH', 'CAB-SURYA'];
    const slots = ['SGK-01', 'SGK-02', 'SGK-03', 'SGK-04', 'SGK-05', 'SGK-06', 'SGK-07'];
    const hold = []; const submit = []; let bad = 0; let made = 0;
    // every partner submits ONE booking at the same moment (one-per-day rule), each on its own cell
    await Promise.all(cs.map(async (c, i) => {
      const h = await c.call('POST', '/api/v1/booking-holds', { date: day, cabinCode: cabins[i % 5], slotCode: slots[Math.floor(i / 5) % 7] });
      hold.push(h.ms); if (h.status !== 201) { bad++; return; }
      const s = await c.call('POST', '/api/v1/bookings', { holdId: h.body.holdId, guests: [{ name: `Load Guest ${i}`, mobile: `97${String(Date.now() + i).slice(-8)}` }],
        purposeCode: 'INVESTMENT_MEET', agenda: 'Load-test booking: discuss a land parcel and the next steps for the partnership.', requestedDecisionMaker: 'NONE', specialRequirements: [] });
      submit.push(s.ms); if (s.status !== 201) bad++; else made++;
    }));
    out.results.push(summary('hold (simultaneous)', hold, 0, 1), summary('submit (simultaneous)', submit, bad, 1));
    out.bookingsCreated = made; out.date = day;
  } else if (scenario === 'reception' || scenario === 'admin') {
    const adm = await adminLogin(base);
    let ws = [adm];
    if (scenario === 'reception') {
      const email = `load.rec.${Date.now()}@sgk.local`; const password = `Load-${Date.now()}-pw`;
      await adm.call('POST', '/api/v1/admin/staff', { fullName: 'Load Reception', email, role: 'RECEPTION', password });
      ws = []; for (let i = 0; i < workers; i++) { const c = client(base); await c.call('POST', '/api/v1/auth/staff/login', { email, password }); ws.push(c); }
    } else ws = Array.from({ length: workers }, () => adm);
    const urls = scenario === 'reception'
      ? [['board', '/api/v1/reception/today'], ['search', '/api/v1/reception/bookings/search?q=Dev']]
      : [['report bookings 366d', `/api/v1/admin/reports/bookings?from=${ist(-365)}&to=${ist(0)}`], ['report utilisation 366d', `/api/v1/admin/reports/utilisation?from=${ist(-365)}&to=${ist(0)}`],
        ['report turnaround 366d', `/api/v1/admin/reports/turnaround?from=${ist(-365)}&to=${ist(0)}`], ['audit page', '/api/v1/admin/audit?page=3'], ['dashboard', '/api/v1/admin/dashboard'], ['system health', '/api/v1/admin/system/health']];
    const lat = Object.fromEntries(urls.map(([n]) => [n, []])); const bad = Object.fromEntries(urls.map(([n]) => [n, 0]));
    await loop(ws, secs, async (c, n) => { const [name, u] = urls[n % urls.length]; const r = await c.call('GET', u); lat[name].push(r.ms); if (r.status !== 200) bad[name]++; });
    for (const [n] of urls) out.results.push(summary(n, lat[n], bad[n], secs));
    const all = Object.values(lat).flat(); out.results.push(summary('ALL', all, Object.values(bad).reduce((a, b) => a + b, 0), secs));
  } else if (scenario === 'availability') {
    const mobiles = (process.env.LOAD_PARTNER_MOBILES || '9811122233,9822233344,9833344455,9844455566,9855566677').split(',').slice(0, 5);
    const cs = []; for (const m of mobiles) cs.push(await partnerLogin(base, m));
    const ws = Array.from({ length: workers }, (_, i) => cs[i % cs.length]);
    const urls = [['calendar', `/api/v1/availability/calendar?month=${ist(0).slice(0, 7)}`], ['day grid', `/api/v1/availability?date=${ist(2)}`]];
    const lat = { calendar: [], 'day grid': [] }; const bad = { calendar: 0, 'day grid': 0 };
    await loop(ws, secs, async (c, n) => { const [name, u] = urls[n % 2]; const r = await c.call('GET', u); lat[name].push(r.ms); if (r.status !== 200) bad[name]++; });
    for (const [n] of urls) out.results.push(summary(n, lat[n], bad[n], secs));
    out.results.push(summary('ALL', [...lat.calendar, ...lat['day grid']], bad.calendar + bad['day grid'], secs));
  } else throw new Error('scenario must be booking | reception | admin | availability');
  console.log(JSON.stringify(out));
})().catch((e) => { console.error(e.message || e); process.exit(1); });
