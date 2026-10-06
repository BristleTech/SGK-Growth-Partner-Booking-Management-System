#!/usr/bin/env node
/* Phase 12 — soak monitor (development/staging only). Samples every N seconds for M seconds:
 * API and worker memory (RSS), database connections, and notification backlog; writes JSON lines.
 * Usage: DATABASE_URL=… node tools/soak-monitor.js <seconds> <intervalSeconds> <outFile> */
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require(path.join(__dirname, '../node_modules/pg'));
const rss = (pattern) => {
  try {
    const line = execSync(`ps -eo pid,rss,args | grep -E "${pattern}" | grep -v grep | head -1`).toString().trim();
    const [pid, kb] = line.split(/\s+/);
    return { pid: Number(pid), rssMb: Math.round(Number(kb) / 1024) };
  } catch { return null; }
};
(async () => {
  const [secs, every, out] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4]];
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    const q = async (sql) => Number((await db.query(sql)).rows[0].n);
    const s = {
      t: new Date().toISOString(), api: rss('node dist/src/main.js'), worker: rss('node dist/src/worker.js'),
      dbConnections: await q(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()`),
      dbWaiting: await q(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`),
      backlogQueued: await q(`SELECT count(*) AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:backlog:%' AND status = 'QUEUED'`),
      backlogSent: await q(`SELECT count(*) AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:backlog:%' AND status = 'SENT'`),
      backlogFailed: await q(`SELECT count(*) AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:backlog:%' AND status = 'FAILED'`),
    };
    fs.appendFileSync(out, JSON.stringify(s) + '\n');
    await new Promise((r) => setTimeout(r, every * 1000));
  }
  await db.end();
})().catch((e) => { console.error(e); process.exit(1); });
