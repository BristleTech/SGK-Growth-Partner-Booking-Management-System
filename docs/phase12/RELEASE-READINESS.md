# Phase 12 — Release-readiness report (branch `phase12/release-testing`; `main` untouched at `ac8b83e`)

**Status: NOT YET COMPLETE.** Every Phase 12 item that can run in the sandbox has passed. Open: the browser
matrix and accessibility checks (need the branch pushed so GitHub CI runs), and three recorded decisions.

| # | Area | Result |
|---|---|---|
| 1 | Test count | 386 automated API tests (272 baseline + 114 Phase 12) + browser journeys in CI |
| 2 | Full suite | **386/386 × 3 consecutive runs**, fresh database each run, 0 deadlocks |
| 3 | Race / concurrency | 51/51 × 4 repeat rounds (+3 full runs), 0 deadlocks; stress: 50-partner same-cell race, 20 mixed Admin actions, 10 check-ins vs 10 no-shows, 6 simultaneous reschedules, 15 concurrent edits, confirm-vs-cancel × 20 |
| 4 | Security | 10 security tests pass (headers, CSRF, injection, XSS, path traversal, oversized/malformed bodies, secret scan, production-config refusals, least privilege, IDOR); RBAC matrix 93 addresses × 8 roles = 95/95 tests pass |
| 5 | QR security | Phase 8 QR suites + QR race pass; QR verifies identically after restore |
| 6 | Notifications | lifecycle/matrix/race suites pass; 2,000-message 5-dispatcher stress: each sent once; 5,000 backlog: all SENT, 0 FAILED, 0 duplicates |
| 7 | Reception | Reception suites + Reception race + stress pass |
| 8 | Reports / audit | M1–M17 exact-value tests pass; audit immutable (also after restore) |
| 9 | System health | job-run, reconciliation (detect-only, data unchanged) tests pass |
| 10 | Browser matrix (Chromium, WebKit, Firefox) | **PENDING — GitHub CI** (12 jobs configured) |
| 11 | Viewport matrix (1366×768, 1440×900, 834×1112, 390×844) | **PENDING — GitHub CI** |
| 12 | Accessibility (axe-core serious/critical = 0, one H1, no overflow, keyboard) | **PENDING — GitHub CI** |
| 13 | Performance / load (sandbox-indicative) | availability p95 409 ms direct API (<500; 698 ms via website, recorded); booking p95 548–877 ms (<1 s); Reception p95 73 ms; Admin max 410 ms (<1 s) |
| 14 | Soak (sandbox-indicative) | 30 min: API memory +0.0 %, worker +8.6 % (≤20 %), ≤12 DB connections, 0 errors / 233,627 requests |
| 15 | Backup / restore | **PASS** — 33 tables identical, sequences identical, integrity 0, KYC byte-identical, QR, numbering continuity, audit immutability |
| 16 | Rebuild from zero | **PASS** — 42 migrations, 5×7 seed, re-run no-op, integrity 0, migrations byte-identical |
| 17 | Dependency audit (production) | high 3 → **0**, critical 0, low 1 → 0; **4 moderate remain** (NestJS major upgrade — founder decision) |
| 18 | Traceability | 24/26 acceptance criteria covered; AC-16 covered by API (clock-dependent); AC-25 pending CI |
| 19 | Integrity rules (24) | 0 on: seeded dev database, restored copy, rebuilt database, automated-test database |

## Defects found and fixed (all regression-tested)

D-01 S2 security headers · D-02 S3 server name revealed · D-03 S2 oversized/malformed body → 500 · D-04 S2 file token in
error logs · D-05 **S1** API hang (second connection inside a transaction) · D-06 S2 calendar under load · D-07 S2
confirm-vs-cancel deadlock · D-08 S2 sessions ended after 15 minutes · plus 3 high-severity dependency issues.

## Open items (release blockers or recorded decisions)

1. **Browser matrix + accessibility in GitHub CI** — push `phase12/release-testing` (not `main`). Phase 7–11 browser tests
   have never run; failures are expected and will be fixed within Phase 12 scope. Sign-in root cause fixed (test
   infrastructure); D-10, D-12, D-13, D-14 fixed; D-15 closed as a test race; D-11 fixed except QR-revocation reason
   wording (unresolved); D-09 logged. Local Chromium 4 viewports: 35/35 each, 0 axe serious/critical: see `E2E-FINDINGS.md`.
2. **Rate limiting** — founder decision B: hosting edge (reverse proxy / WAF), Phase 14; required before production security sign-off.
3. **4 moderate dependency issues** — NestJS 10 → 11+ major upgrade: founder decision (not release-blocking under criterion 9).
4. **Load results are sandbox-indicative** — Phase 13 staging load/soak tests are binding.
5. Phase 13/14 items: real SMS/OTP and notification providers, production file storage, external penetration test,
   real-phone QR scan, production backups/monitoring, DPDP review, hosting, domain, HTTPS.

## Commits on `phase12/release-testing`

`b7daba8` WIP checkpoint · `dcd5c70` D-06, D-07 · `3cdb92e` load results · `be16520` dependencies, browser matrix,
accessibility, traceability · `af43c67` D-08 · `4df59b1` soak/backlog · `bcc690c` backup/restore · `838110a` rebuild ·
(this report).
