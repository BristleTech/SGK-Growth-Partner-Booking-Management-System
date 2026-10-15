# Phase 12 — Release-readiness report (branch `phase12/release-testing`; `main` untouched at `ac8b83e`)

**Status: Phase 12 testing complete — ready for the Phase 12 close decision.** Verified at commit `5803caa` by GitHub
Actions run **38022874946** (10 Oct 2026): the core test job and all 12 browser jobs passed. The items left open below are
approved deferrals or decisions, not failing tests. Phase 12 is not merged into `main`.

| # | Area | Result | Evidence |
|---|---|---|---|
| 1 | Test count | 386 automated API tests (272 baseline + 114 Phase 12); 35 browser tests per browser job | `apps/api/test/`, `apps/web/e2e/` |
| 2 | Full API suite | **PASS** — 386/386 in CI (run 38022874946, core `test` job: typecheck, `npm test`, build); earlier 386/386 × 3 consecutive runs, fresh database each run, 0 deadlocks | GitHub Actions; sandbox runs |
| 3 | Race / concurrency | **PASS** — 51/51 × 4 repeat rounds (+3 full runs), 0 deadlocks; stress: 50-partner same-cell race, 20 mixed Admin actions, 10 check-ins vs 10 no-shows, 6 simultaneous reschedules, 15 concurrent edits, confirm-vs-cancel × 20 | part of the 386 suite |
| 4 | Security | **PASS** — 10 security tests (headers, CSRF, injection, XSS, path traversal, oversized/malformed bodies, secret scan, production-config refusals, least privilege, IDOR); RBAC matrix 93 addresses × 8 roles = 95/95 tests | part of the 386 suite |
| 5 | QR security | **PASS** — Phase 8 QR suites + QR race; QR verifies identically after restore | part of the 386 suite; backup/restore |
| 6 | Notifications | **PASS** — lifecycle/matrix/race suites; 2,000-message 5-dispatcher stress: each sent once; 5,000 backlog: all SENT, 0 FAILED, 0 duplicates | part of the 386 suite; `results/SOAK-AND-BACKLOG.md` |
| 7 | Reception | **PASS** — Reception suites + Reception race + stress (API); browser journeys `reception.spec.ts:57` and `:109` passed (see row 10) | 386 suite; run 38022874946 |
| 8 | Reports / audit | **PASS** — M1–M17 exact-value tests; audit immutable (also after restore) | part of the 386 suite |
| 9 | System health | **PASS** — job-run, reconciliation (detect-only, data unchanged) tests | part of the 386 suite |
| 10 | Browser matrix (Chromium, Firefox, WebKit) | **PASS** — all 12 browser jobs succeeded. Per the CTO's review of the GitHub Actions job logs, every browser job's test summary showed **35 passed, 0 failed, 0 skipped**, and both Reception journeys (`reception.spec.ts:57`, `:109`) passed | GitHub Actions run 38022874946 at `5803caa` |
| 11 | Viewport matrix (1366×768, 1440×900, 834×1112, 390×844) | **PASS** — each browser passed at all four viewports | run 38022874946 |
| 12 | Accessibility | **PASS** — `a11y-layout.spec.ts` passed in all 12 jobs. Its assertions: one H1 per screen, no horizontal overflow, axe-core serious/critical = 0 on 26 screens (public, partner, Admin, Reception, leader), keyboard-only sign-in with visible focus, `/book` calendar grid structure and arrow-key navigation (D-10). Per-screen axe reports were reviewed in local Chromium runs; in CI the pass/fail result of the same assertions is the evidence | run 38022874946; `E2E-FINDINGS.md` |
| 13 | Performance / load (**sandbox-indicative**) | availability p95 409 ms direct API (<500; 698 ms via website, recorded); booking p95 548–877 ms (<1 s); Reception p95 73 ms; Admin max 410 ms (<1 s). **Binding load tests are in Phase 13 staging** | `tools/`, `results/*.json` |
| 14 | Soak (**sandbox-indicative**) | 30 min: API memory +0.0 %, worker +8.6 % (≤20 %), ≤12 DB connections, 0 errors / 233,627 requests. **Binding soak test is in Phase 13 staging** | `results/SOAK-AND-BACKLOG.md` |
| 15 | Backup / restore | **PASS** — 33 tables identical, sequences identical, integrity 0, KYC byte-identical, QR, numbering continuity, audit immutability | `results/BACKUP-RESTORE.md` |
| 16 | Rebuild from zero | **PASS** — 42 migrations, 5×7 seed, re-run no-op, integrity 0, migrations byte-identical | `results/REBUILD-FROM-ZERO.md` |
| 17 | Dependency audit (production) | critical 0, high 3 → **0**, low 1 → 0; **4 moderate remain open** (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `file-type` via `@nestjs/common`; fix = NestJS major upgrade — founder decision). The application does not import `file-type` or use Nest's `FileTypeValidator` on uploads | `npm audit --omit=dev`, re-checked 10 Oct 2026 |
| 18 | Traceability | **26/26** acceptance criteria covered; AC-16 by backend tests only (clock-dependent); AC-24 covered except real SMS OTP (Phase 13/14) | `TRACEABILITY.md` |
| 19 | Integrity rules (24) | 0 on: seeded dev database, restored copy, rebuilt database, automated-test database | `apps/api/scripts/integrity-check.ts` |

The load, soak, backup/restore and rebuild results were produced before the browser-test rounds; no API source, database
migration or API script has changed since those runs (later commits change browser tests, web screens and documentation).

## Defects found and fixed (all regression-tested)

D-01 S2 security headers · D-02 S3 server name revealed · D-03 S2 oversized/malformed body → 500 · D-04 S2 file token in
error logs · D-05 **S1** API hang (second connection inside a transaction) · D-06 S2 calendar under load · D-07 S2
confirm-vs-cancel deadlock · D-08 S2 sessions ended after 15 minutes · D-10 S2 `/book` calendar grid semantics
(accessibility) · D-11 S3 History wording (2 of 3 parts — see open items) · D-12 S3 `/profile` H1 · D-13 S3
`/admin/calendar` H1 · D-14 S2 keyboard access to scrollable tables/chart · plus 3 high-severity dependency issues.
D-15 was closed as a test race (not an application defect). Details: `E2E-FINDINGS.md`.

## Open items (approved deferrals and decisions)

1. **D-11 remainder** — the QR-revocation reason is still shown as a code (`CANCELLED`, `CHECKED_IN`, `NO_SHOW`,
   `RESCHEDULED`, `REPLACED`, `SENT_BACK_TO_LEADERSHIP`); wording awaits approval (none invented).
2. **D-09** — real-device verification of OTP paste / SMS one-time-code autofill: **Phase 13 UAT**.
3. **4 moderate production dependency findings** — open; NestJS 10 → 11+ major upgrade is a founder decision.
4. **Rate limiting** — general rate limiting at the hosting edge (reverse proxy / WAF), Phase 14 (founder decision B);
   **required before production security sign-off**.
5. **Load and soak results are sandbox-indicative** — the Phase 13 staging load/soak tests are binding.
6. **AC-16** (expiry releases the resource) has backend-test coverage only (controlled clock); no browser proof.
7. Phase 13/14 items: real SMS/OTP and notification providers, production file storage, external penetration test,
   real-phone QR scan, production backups/monitoring, DPDP review, hosting, domain, HTTPS.
8. CI maintenance (not a release blocker): GitHub reports that the workflow's actions run on deprecated Node 20, and that
   `ubuntu-latest` moves to Ubuntu 26 from 19 Oct 2026.

## Commits on `phase12/release-testing`

`b7daba8` WIP checkpoint · `dcd5c70` D-06, D-07 · `3cdb92e` load results · `be16520` dependencies, browser matrix,
accessibility, traceability · `af43c67` D-08 · `4df59b1` soak/backlog · `bcc690c` backup/restore · `838110a` rebuild ·
`50cb821` release-readiness report · `fa932d8` explicit timeout for the D-06 equivalence test · `9597db0` browser-test
sign-in helpers · `99759cc` D-10, D-11, six outdated assertions · `b915abb` D-12, Reception QR-pass test (R24) ·
`40af458` D-13, D-14, D-15 closed, deterministic Reception tests · `09c2635` Firefox timing races (calendar load, partner
sign-in) · `9e98e7c` a11y sweeps vs WebKit navigation · `b370e21` leadership.spec exact-row open · `0403c4c` Admin landing
and calendar hydration waits · `cf8d77e` frozen-journeys exact-row open · `5803caa` admin-ops and registration exact-row
open · (this documentation update).
