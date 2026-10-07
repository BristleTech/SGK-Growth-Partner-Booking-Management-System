# Phase 12 — Rebuild from zero — PASS

`tools/rebuild-from-zero-test.sh` on a brand-new empty database (`sgk_rebuild`):

| Check | Result |
|---|---|
| Starting point | 0 tables |
| Migrations applied | 42 (0001–0042), recorded in `public.schema_migrations` |
| Seed | 5 cabins × 7 slots = 35 cabin-slots per day |
| First Admin creation | works |
| Re-running migrations | no change ("database already up to date") |
| Integrity rules | all 24 = 0 |
| Migration files byte-for-byte | 42 checked, all identical: 0001–0039 vs `b2b56e5`, 0040–0042 vs `7b72de3` |

The automated test suite also rebuilds its own database from zero (drop all schemas → apply all migrations) before every full run.
Full output: `rebuild-from-zero-output.txt`.
