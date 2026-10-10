# Phase 13 — Deployment guide (Hostinger VPS, Docker Compose)

Status: **prepared, not deployed.** Nothing in this guide has been run on a real server. No DNS record, VPS or
certificate exists yet for `growthpartner-staging.shrigurukeshavprojects.com` or `growthpartner.shrigurukeshavprojects.com`.
The existing Hostinger Cloud Startup company website is not touched by anything here: this application runs on its
own, separate VPS.

## 1. What the kit contains

| Path | Purpose |
|---|---|
| `deploy/docker/Dockerfile` | Two images from one file: `api` (API, background worker, migrations and admin scripts) and `web` (Next.js). Non-root (`node`, uid 1000). No secrets inside. |
| `deploy/compose.yaml` | PostgreSQL 16, Redis 7, migrate / ops one-off containers, api, worker, web, Caddy (profile `edge`). |
| `deploy/caddy/Caddyfile.staging` / `.production` | HTTPS (automatic certificates), security headers, staging access gate, log redaction. |
| `deploy/env/staging.env.example` / `production.env.example` | Templates. The filled-in `deploy/env/<env>.env` is git-ignored and lives only on its server. |
| `deploy/scripts/generate-secrets.sh` | Fills every secret still `CHANGE_ME` with a new random value; never prints a secret. |
| `deploy/scripts/check-env.sh` | Refuses an unsafe env file (permissions, placeholders, http, test drivers, weak or reused keys, production). |
| `deploy/scripts/deploy.sh` | env check → images → database + Redis → pre-migration backup → migrations → app DB login → integrity check → app → smoke test. |
| `deploy/scripts/bootstrap.sh` | One-time first Admin. |
| `deploy/scripts/db-app-role.sh` | Creates / updates the least-privilege database login (member of `sgk_app_role`). |
| `deploy/scripts/smoke-test.sh` | Post-deploy checks; `--failure-drills` proves the health check reports Redis / PostgreSQL failures. |
| `deploy/scripts/backup.sh` | Encrypted database + KYC-file backup, verified after writing. |

## 2. Layout on one VPS

```
Internet ──443/80──▶ Caddy (TLS, gate, headers)            ┐
                        │ 127.0.0.1:WEB_PORT                │ host network: all traffic between these is
                        ▼                                    │ loopback, so the API's "trust proxy: loopback"
                     Next.js web (127.0.0.1 only) ──/api/v1──▶ NestJS API (127.0.0.1 only)
                                                     NestJS worker (no port)
                                    │ 127.0.0.1:5432 / :6379 (published to loopback only)
                        ┌───────────┴───────────┐
                     PostgreSQL 16           Redis 7 (password, noeviction)
                     volume pgdata           volume redisdata
                     KYC / profile files: volume kycfiles (AES-256-GCM by the application)
```

Why the host network for Caddy, web, api and worker: the API records the visitor's address (audit log, OTP requests)
and trusts forwarded addresses only from the same machine. Caddy replaces any client-sent `X-Forwarded-For` with the
real address, the website forwards it to the API over loopback, and the API stores it. Verified locally: a request
from 192.0.2.2 carrying a forged `X-Forwarded-For: 6.6.6.6` was stored as `192.0.2.2`.

Only Caddy listens publicly. `smoke-test.sh` fails if the web, API, PostgreSQL or Redis port listens anywhere but 127.0.0.1.

## 3. Server prerequisites (staging VPS)

- A **separate** Hostinger VPS (KVM) for staging; production later on its own VPS. Indian data-centre region if offered.
  Suggested minimum for staging: 2 vCPU, 8 GB RAM, 100 GB disk (images build on the server).
- Ubuntu 24.04 LTS, automatic security updates, time sync (`timedatectl`), SSH keys only, no root SSH login.
- Docker Engine 25 or newer with the Compose plugin (`docker compose version`), BuildKit (default).
- A deploy user in the `docker` group. `openssl`, `git`, `iproute2` (`ss`), `curl`.
- Firewall (UFW, and Hostinger's panel firewall if enabled): allow 22 (SSH), 80, 443 only. Docker publishes PostgreSQL
  and Redis on 127.0.0.1 only, so they are never reachable from outside even though Docker bypasses UFW for published
  ports.
- Hostinger VPS snapshots/backups enabled in the panel (in addition to `backup.sh`).

## 4. Staging and production are separate

| | Staging | Production (prepared only) |
|---|---|---|
| Server | own VPS | own VPS |
| Hostname | growthpartner-staging.shrigurukeshavprojects.com | growthpartner.shrigurukeshavprojects.com |
| Env file | `deploy/env/staging.env` (on staging VPS only) | `deploy/env/production.env` (on production VPS only) |
| Database | `sgk_staging` | `sgk_production` |
| Secrets, keys, passwords | generated on the staging VPS | generated separately on the production VPS; never copied from staging |
| Caddyfile | access gate, `noindex`, robots disallow | no gate |
| OTP | test mode (codes in the API container log) | requires an approved SMS provider — **not deployable yet** |
| Data | synthetic only: specimen KYC files, fictitious guests, consenting staff phone numbers | real data |
| Backups | `/var/backups/sgk-staging`, own passphrase | own location, own passphrase |

`check-env.sh` and the application both refuse `APP_ENV=production` today.

## 5. First staging deployment (when approved)

```bash
# on the staging VPS, as the deploy user
git clone https://github.com/BristleTech/SGK-Growth-Partner-Booking-Management-System.git sgk && cd sgk
git checkout <approved commit on phase13/staging-deployment>

cp deploy/env/staging.env.example deploy/env/staging.env && chmod 600 deploy/env/staging.env
deploy/scripts/generate-secrets.sh deploy/env/staging.env        # fills all secrets
docker run --rm caddy:2 caddy hash-password --plaintext '<tester password>'   # → STAGING_GATE_HASH='…' (single quotes)
nano deploy/env/staging.env                                       # ACME_EMAIL, STAGING_GATE_HASH, FIRST_ADMIN_*
sudo mkdir -p /etc/sgk /var/backups/sgk-staging && sudo chown "$USER" /etc/sgk /var/backups/sgk-staging
openssl rand -base64 48 > /etc/sgk/staging-backup.passphrase && chmod 600 /etc/sgk/staging-backup.passphrase
#   keep a copy of the passphrase in SGK's password manager — backups cannot be restored without it

deploy/scripts/check-env.sh staging
deploy/scripts/deploy.sh staging            # no --edge yet: no public HTTPS until DNS exists
deploy/scripts/bootstrap.sh staging         # first Admin; then remove FIRST_ADMIN_* from the env file
```

Then, only after the owner has created the DNS record `growthpartner-staging` → the staging VPS address:

```bash
deploy/scripts/deploy.sh staging --edge     # starts Caddy; certificate is obtained automatically
deploy/scripts/smoke-test.sh staging --edge
```

In the browser: sign in at `/staff/login`, set up the authenticator, add holidays, create MD / CEO / BDM / Reception
accounts (named people). Testers register as Growth Partners through the normal flow with **specimen** KYC files.

## 6. Routine deployments and rollback

```bash
git fetch && git checkout <approved commit>
deploy/scripts/deploy.sh staging --edge
```

- A pre-migration backup is taken automatically whenever the database already has a schema.
- Migrations are forward-only. A failing migration rolls back its own transaction and stops the deploy **before** the
  new version starts; the running version keeps serving.
- Rollback without schema change: check out the previous commit and run `deploy.sh` again.
- Rollback across a migration: restore the pre-migration backup (§9), then deploy the previous commit.

## 7. Migrations

- `node dist/scripts/migrate.js` (inside the `migrate` container, as the database owner) applies pending files from
  `apps/api/db/migrations`, each in its own transaction. A PostgreSQL advisory lock serialises runners, so a retried or
  doubled deploy cannot apply a migration twice.
- `migrate.js --check` exits 3 if anything is pending; `deploy.sh` and `smoke-test.sh` run it.
- Never edit the database by hand (TS §39). The integrity rules (TS §44) run on every deploy and must all be 0.

## 8. Health checks, logs and monitoring

| Check | Healthy | Unhealthy |
|---|---|---|
| `GET /api/v1/health` (API, also through the website and Caddy) | `200 {"status":"ok","database":"up","redis":"up"}` | `503` with `database` and/or `redis` = `down` (each check gives up after 2 s) |
| api container | health 200 | — |
| worker container | a job started in the last 2 minutes (it runs every 15 s) | no recent run (worker stopped, or Redis / PostgreSQL unreachable) |
| web container | `/login` 200 | — |

- Add an external uptime monitor (e.g. UptimeRobot / Better Stack, free tier) on
  `https://growthpartner-staging.shrigurukeshavprojects.com/api/v1/health` expecting 200; it bypasses the tester gate.
- `docker compose -f deploy/compose.yaml --env-file deploy/env/staging.env ps` shows container health.
- Logs: `docker logs sgk-staging-api-1` (also worker, web, caddy). Rotated at 10 MB × 5 per container.
  **The API log contains partner OTP codes while OTP is in test mode** — restrict server access to named operators.
- Caddy's access log redacts cookies, the Authorization header, QR-pass links, signed file links and every query string.
- Admin → System health shows job runs and the reconciliation result.

## 9. Backups and restore

```bash
deploy/scripts/backup.sh staging                       # writes and verifies /var/backups/sgk-staging/<UTC time>/
deploy/scripts/backup.sh staging --verify <folder>     # re-verify a backup
# daily at 02:30 IST (crontab -e):
# 30 2 * * * cd /home/deploy/sgk && deploy/scripts/backup.sh staging >> /var/log/sgk-backup.log 2>&1
```

Each folder holds `database.dump.enc`, `files.tar.gz.enc`, `SHA256SUMS`, `BACKUP-INFO`. Copy folders **off the server**
(owner decision: e.g. Hostinger object storage or another provider in India) — a backup on the same VPS does not survive
the loss of that VPS.

Restore drill (into a separate database; does not touch the live one):

```bash
C="docker compose -f deploy/compose.yaml --env-file deploy/env/staging.env"
set -a; . <(grep -E '^(POSTGRES_OWNER_USER|POSTGRES_OWNER_PASSWORD|POSTGRES_DB|POSTGRES_PORT|BACKUP_PASSPHRASE_FILE)=' deploy/env/staging.env); set +a
B=/var/backups/sgk-staging/<folder>
PGPASSWORD=$POSTGRES_OWNER_PASSWORD $C exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U $POSTGRES_OWNER_USER -d postgres -c "CREATE DATABASE restore_check"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:$BACKUP_PASSPHRASE_FILE -in $B/database.dump.enc \
  | PGPASSWORD=$POSTGRES_OWNER_PASSWORD $C exec -T -e PGPASSWORD postgres pg_restore -h 127.0.0.1 -U $POSTGRES_OWNER_USER -d restore_check --exit-on-error
IMAGE_TAG=$(cat deploy/.deployed-staging) $C run --rm -e DATABASE_URL="postgresql://$POSTGRES_OWNER_USER:$POSTGRES_OWNER_PASSWORD@127.0.0.1:$POSTGRES_PORT/restore_check" ops node dist/scripts/integrity-check.js
PGPASSWORD=$POSTGRES_OWNER_PASSWORD $C exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U $POSTGRES_OWNER_USER -d postgres -c "DROP DATABASE restore_check"
```

Full restore (disaster only, owner approval): stop `api worker web`, drop and recreate the database, `pg_restore` as
above into `$POSTGRES_DB`, unpack `files.tar.gz.enc` into the `kycfiles` volume, run `db-app-role.sh`, start, smoke test.

## 10. Secrets

- All secrets live only in `deploy/env/<env>.env` on that environment's server (chmod 600) and in SGK's password
  manager. Never in Git, images, chat, tickets or screenshots. `check-env.sh` rejects a tracked or world-readable file.
- Per-environment and never reused: database passwords, Redis password, OTP HMAC key, session signing key, TOTP key,
  file-encryption key, QR signing keys, backup passphrase.
- **Do not rotate** `TOTP_ENCRYPTION_KEY` or `FILE_ENCRYPTION_KEY` casually: stored authenticator secrets and KYC files
  are encrypted with them (rotation needs a re-encryption step, not provided). `SESSION_SIGNING_KEY` rotation signs
  everyone out. QR keys rotate by adding `2:<new key>` and setting `QR_SIGNING_ACTIVE_VERSION=2` (README).
- Containers receive secrets as environment variables; anyone with Docker access on the VPS can read them
  (`docker inspect`). Limit Docker access to the deploy user.

## 11. Test data on staging

No real customer KYC, Aadhaar, PAN or other personal documents, ever. Use generated specimen files stamped
"SPECIMEN – NOT A REAL DOCUMENT", fictitious guest names and numbers, and phone numbers of SGK staff who agreed to take
part. At the end of UAT, delete the staging database, the `kycfiles` volume, backups and logs, and record the date.

## 12. Known limits (see the Phase 13A report for the full list)

- Partner OTP: test mode only (no SMS provider) — real-phone OTP delivery cannot be tested until a provider is approved.
- SMS / WhatsApp / email notifications: no provider; rows are recorded as "Skipped · Channel inactive".
- Edge rate limiting is not configured (Caddy has no built-in rate limiter; decision B: Phase 14).
- KYC storage is the application's encrypted local store on a Docker volume (P3-8 production storage still open);
  virus scanning (P3-20) not implemented.
- `API_ORIGIN`, `COOKIE_SECURE` (HSTS) and the OTP test-mode caption are fixed when the web image is built;
  `deploy.sh` passes them from the env file, so changing `API_PORT` or `COOKIE_SECURE` requires a redeploy.
