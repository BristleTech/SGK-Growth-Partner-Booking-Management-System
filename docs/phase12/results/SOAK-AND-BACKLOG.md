# Phase 12 — 30-minute soak and 5,000-notification backlog (sandbox-indicative)

Environment: 1-CPU shared sandbox (database, Redis, API, worker, website and load generator on one CPU), measured
directly against the API (founder decision: load-test Option 1). Indicative only — Phase 13 staging is binding.

| Run | Outcome |
|---|---|
| 1 (`soak-run1-interrupted-by-sandbox-restart.jsonl`) | Invalid: load requests were refused from minute 15 (later traced to D-08) and the sandbox restarted at ~21 min |
| 2 | Invalid: every request refused with 401 from minute 15 → root cause **D-08** (website never renewed the 15-minute access token); fixed in `af43c67` |
| 3 (`soak-30min-run3-pass.jsonl`) | **Pass** — 11:59–12:29 UTC, with the D-08 fix |

Run 3 (load: 10 availability users, 3 Reception staff, 1 Admin; 5,000 queued notifications at the start):

| Check | Target | Result |
|---|---|---|
| API memory growth | ≤ 20 % | 127 → 127 MB (+0.0 %), peak 130 MB |
| Worker memory growth | ≤ 20 % | 81 → 88 MB (+8.6 %) |
| Database connections | no exhaustion | ≤ 12, 0 lock waits |
| Errors | 0 | 0 in 233,627 requests (availability 165,063; Reception 58,667; Admin 9,897) |
| Session renewal (D-08) | no sign-outs | 22 silent renewals, 0 "please sign in" |
| Latency (per-minute p95) | availability < 500 ms, Reception < 500 ms, Admin < 1 s | 136–187 ms, 120–161 ms, 304–402 ms (worst single requests 540 / 452 / 690 ms) |
| Backlog | clears, no duplicates, no FAILED | 5,000 SENT, 1 attempt each (5,000 attempt rows), 0 FAILED, 0 duplicate keys; ~25 min at the approved rate of 50 per 15 s |
| Server error logs | — | 0 errors in API and worker logs |
