# Phase 12 — Backup and restore test (T6) — PASS

Method (approved): `pg_dump` (custom format) + an encrypted-KYC file-store copy, restored into a NEW database and
directory with `tools/backup-restore-test.sh`. Source: development database reset and seeded through the real API
(`tools/dev-reset.sh`, `tools/seed-journeys.py`) plus one partner registered with real KYC uploads. The API and worker
were paused during backup and comparison so the live source could not change in between (a first attempt with the
worker running showed only new `platform.job_runs` rows written after the backup — a test-method issue, not a backup fault).
Run after 18:00 IST, so the day's check-in / completion journeys were correctly not bookable; the check-in and outcome
tables were empty in this backup (their restore is covered by the generic table comparison).

| Check | Result |
|---|---|
| Backup / restore time | < 1 s / 1 s (dump 168,741 bytes; KYC archive 707 bytes) |
| Tables: row counts + content checksum | **IDENTICAL — all 33 tables** |
| Sequences (Booking number, GP number, audit, job runs, attempts) | **IDENTICAL** |
| Integrity rules on the restored database | **all 24 = 0** (again after new activity on the restored copy) |
| KYC file store | **IDENTICAL (3 files)**; through the restored API both KYC documents decrypt **byte-for-byte** to the originals |
| Staff sign-in (password + authenticator) on the restored copy | works |
| QR verification on the restored copy | same answer as the source (approved Phase 8 result `QR_EXPIRED` outside the meeting day — the signature verified) |
| Booking Reference continuity | next booking `SGK-GP-2026-000009` (source sequence at 8) — no reuse |
| GP ID continuity | next activation `SGP-GP-000006` (source at 000005) — no reuse |
| Audit immutability after restore | UPDATE and DELETE on `platform.audit_events` refused by the immutability trigger |

Production backup provider, schedule, encryption at rest and restore drills remain Phase 14.
