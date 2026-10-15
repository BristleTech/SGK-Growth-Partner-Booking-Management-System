# Phase 13A — Deployment preparation: report

Branch `phase13/staging-deployment`, created from `phase12/release-testing` at `bb450ea` (verified on GitHub on
10 Oct 2026: the remote had only `main` = `ac8b83e` and `phase12/release-testing` = `bb450ea`; no Phase 13 branch
existed; CI run 38026129815 on `bb450ea` succeeded, all 13 jobs). `main` is untouched. Nothing was deployed, no DNS was
changed, no hosting was bought, no real OTP or message was sent. **Neither subdomain is configured.**

## 1. Changes

Application (with tests):

| File | Change |
|---|---|
| `apps/api/src/health/health.service.ts` (new), `health.controller.ts`, `app.module.ts` | `GET /api/v1/health` reports `database` and `redis`; **503** when either is down (2 s limit per check; one shared Redis connection, no reconnect loop). No `REDIS_URL`: `not_configured` — accepted in development/test, unavailable in staging/production. Body shape keeps `status` and `database`. |
| `apps/api/scripts/migrate.ts` | Works when compiled (`dist/scripts` → `db/migrations`), with ts-node, or with `MIGRATIONS_DIR`; missing/empty folder is an error; advisory lock serialises concurrent runners; `--check` (exit 3 if pending). Migration files unchanged. |
| `apps/api/scripts/worker-healthcheck.ts` (new) | Worker container health: a job run started within N seconds (platform.job_runs). |
| `apps/api/src/main.ts` | Optional `API_HOST` (bind to 127.0.0.1 on a server); unset = previous behaviour. |
| `apps/api/test/health.spec.ts`, `deploy-migrate.spec.ts` (new) | +10 tests (see §2). |

No booking rule, permission, authentication, session, OTP, KYC, QR or notification behaviour was changed.

Deployment kit (new): `.dockerignore`, `deploy/docker/Dockerfile`, `deploy/compose.yaml`,
`deploy/caddy/Caddyfile.{staging,production}`, `deploy/env/{staging,production}.env.example`,
`deploy/scripts/{lib,generate-secrets,check-env,deploy,bootstrap,db-app-role,smoke-test,backup}.sh`,
`docs/phase13/DEPLOYMENT-GUIDE.md`, README section, `.gitignore` rules for server env files / deploy state / backups,
CI job `deploy-images` ("deploy kit").

## 2. Verification (development sandbox, 10 Oct 2026)

| Check | Result |
|---|---|
| API test suite | **396 / 396 passed** (386 existing + 10 new), 38 suites; typecheck and production build pass |
| New tests | health 200 with both up; 503 database down; 503 Redis down (API keeps serving); 503 both; `not_configured` 200 in test / 503 in staging; recovery after a dropped Redis connection; migrations resolved from ts-node, compiled and `MIGRATIONS_DIR` layouts; empty folder refused; two concurrent runners apply 42 migrations exactly once, lock released, re-run no-op; failing migration rolls back and stops; worker health check |
| Images | `api` and `web` built from the Dockerfile; both run as `node` (uid 1000); `dist/scripts/migrate.js` finds the 42 migrations; web build output carries `API_ORIGIN` and HSTS as set at build time |
| `deploy.sh staging` (first run, empty database) | env check → build → PostgreSQL/Redis healthy → backup skipped (empty) → 42 migrations → `--check` up to date → least-privilege login `sgk_app` → integrity 24/24 rules = 0 → api/web/worker healthy → smoke test all PASS |
| `deploy.sh staging` (second run) | pre-migration encrypted backup taken and verified; migrations no-op; smoke all PASS |
| Smoke test with failure drills | Redis stopped → 503 `redis: down`; back → 200; PostgreSQL stopped → 503 `database: down`; back → 200; no container restarted; worker resumed its jobs |
| Listening addresses | web, API, PostgreSQL, Redis listen on 127.0.0.1 only |
| **Browser suite against the containers** | API and worker connected as `sgk_app` (member of `sgk_app_role`, least privilege): **35 passed, 0 failed, 0 skipped** (Chromium 1366×768, 13.1 min, around 12:45–13:00 IST; both Reception journeys ran). No "permission denied" in any container log. Integrity 0 afterwards |
| KYC storage | files on the `kycfiles` volume are encrypted (no file signature visible), mode 600, owner `node` |
| Backup / restore | encrypted backup (database + KYC files: 3 files after the browser suite) verified; documented restore drill restored into a separate database and the integrity check passed there |
| Caddy (staging config, local certificate for `localhost`) | health 200 without password; pages 401 without / with wrong password, 200 with it; HTTP → HTTPS 308; `X-Robots-Tag: noindex` (also on the 401); robots.txt disallow; no `Server` header; HSTS present; access log redacts `/p/…`, `/api/v1/files/…`, query strings and Authorization |
| Real client address | request from 192.0.2.2 with forged `X-Forwarded-For: 6.6.6.6` stored as `192.0.2.2` in `identity.otp_challenges` |
| `check-env.sh` | accepts a complete staging file; rejects world-readable file, http URL, `COOKIE_SECURE=false`, outbox file, test notification driver, weak Redis password; refuses production |
| CI job replay | the new job's steps, run literally from a fresh clone: all passed |
| Compose with official image names | `docker compose config` valid |
| shellcheck | clean |

**Limits of this verification — not yet proven:**
- Docker Hub is blocked in the sandbox, so the local runs used **stand-in base images** (Ubuntu 24.04 with Node 22.22,
  PostgreSQL 16 and Redis 7 from Ubuntu packages, Caddy 2.10.2). The official `node:22-bookworm-slim`, `postgres:16`,
  `redis:7` and `caddy:2` images will first be exercised by the new CI job once the branch is pushed (not pushed —
  awaiting approval).
- Nothing has run on a Hostinger VPS; no real certificate (ACME), DNS or firewall has been tested.
- Browser suite run once, Chromium 1366×768 only, against the containers (the full 12-job matrix runs in CI on the
  non-container setup).

## 3. Remaining blockers and decisions

1. **Approval to push** `phase13/staging-deployment` (runs CI including the new deploy-kit job on official images).
2. **Staging VPS** (owner purchase; separate from the Cloud Startup website), SSH access for the deploy user.
3. **DNS** `growthpartner-staging` → staging VPS (owner action, after the VPS exists; only then `--edge`).
4. **ACME e-mail**, **tester gate password**, **first Admin** name/e-mail, **backup passphrase** custody, **off-server
   backup location**.
5. Real-phone OTP: no SMS provider (test mode only; codes in the API log). Owner decision A/B from the readiness report.
6. External notifications: no provider (recorded as Skipped).
7. Edge rate limiting not configured (decision B, Phase 14) — Caddy core has none; needs a plugin build or a WAF.
8. Production storage (P3-8) and virus scanning (P3-20) open; KYC on the encrypted local volume for staging.
9. Production remains blocked (application and `check-env.sh` refuse it).
10. Carried over: D-09, D-11 wording, 4 moderate dependency findings (NestJS upgrade decision), external penetration
    test, DPDP review, CI actions on deprecated Node 20 / `ubuntu-latest` change from 19 Oct 2026.

## 4. Next steps (each needs approval)

1. Review this branch; approve pushing `phase13/staging-deployment` (never `main`); confirm the deploy-kit CI job and
   the existing jobs pass on official images.
2. Owner provisions the staging VPS (Ubuntu 24.04, ≥ 2 vCPU / 8 GB / 100 GB) and gives the deploy user SSH access.
3. Phase 13B — provisioning: server hardening and firewall, Docker, clone the approved commit, env file + secrets,
   `deploy.sh staging` without `--edge`, `bootstrap.sh`, backup cron. Then owner creates DNS; `deploy.sh staging --edge`;
   smoke test over HTTPS; external uptime monitor; restore drill on the server.
4. Then the staging go/no-go checklist and UAT plan from the readiness assessment.
