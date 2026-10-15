# Production launch runbook — growthpartner.shrigurukeshavprojects.com

Prepared 2026-10-15 on branch `phase13/remove-placeholders`. Owner decisions recorded the same day:

| # | Decision |
|---|---|
| 1 | Email OTP is the production sign-in method, subject to a confirmed real-inbox delivery |
| 2 | KYC files: encrypted private storage, strict access, off-server backups |
| 3 | Malware scanning before public KYC uploads (ClamAV, fail closed) |
| 4 | Privacy policy drafted for legal review (`apps/web/lib/privacy-policy.ts`, page `/privacy`) |
| 5 | No booking email notifications in V1 |
| 6 | Primary domain `growthpartner.shrigurukeshavprojects.com` |
| 7 | `www` redirect optional, disabled until its DNS record exists (`deploy/caddy/Caddyfile.production`) |
| 8 | Production isolated from staging on the same VPS srv2050532 (own checkout, database, Redis, scanner, storage, ports, secrets, backups) |

Nothing in this runbook has been run. Each stage needs the owner's approval.

## What the code now enforces

- `APP_ENV=production` starts only with: email OTP over verified TLS, HTTPS links, Secure cookies, approved request
  limits, no test drivers or outbox files, and ClamAV scanning (`UPLOAD_SCAN_MODE=none` is refused on servers).
- Every upload is scanned before it is stored. Malware → field error, nothing stored, `UPLOAD_MALWARE_BLOCKED` in the
  security audit log. Scanner down / slow / error → 503 "Nothing was saved", nothing stored.
- `check-env.sh production` refuses: a staging env file in the checkout, ports already used by staging, staging
  hostnames / database / backup paths, an access gate, a missing off-server backup target, any `CHANGE_ME`.
- `launch-audit.sh production` fails while `/privacy` still contains `[CONFIRM` (the unapproved draft).

## Same VPS as staging (srv2050532) — owner decision 2026-10-15

Production runs beside staging on the existing VPS, fully separated: own checkout (`/opt/sgk-production/app`), env
file, Compose project `sgk-production` (own database, Redis, ClamAV, KYC volume), ports 3100 / 4100 / 5433 / 6380 /
3311 (staging: 3000 / 4000 / 5432 / 6379 / 3310, all on 127.0.0.1), secrets, backup folder and passphrase.
Ports 80/443 can have only one owner, so one shared Caddy (`deploy/edge`, project `sgk-edge`) serves both host names:
staging keeps its tester gate and noindex, production is public. `deploy/scripts/edge.sh switch` hands the ports over
(a few seconds for staging) and switches back automatically if staging is not served afterwards.
`check-env.sh` refuses ports used by staging and a staging env file in the production checkout.
Test: `deploy/tests/edge.test.sh` (routing, gate, headers, forged X-Forwarded-For, HTTP→HTTPS).

## Commands (production checkout; `sudo` where Docker is used)

1. Capacity and DNS (read-only): `free -h; df -h /; dig +short growthpartner.shrigurukeshavprojects.com`
2. Checkout: `sudo install -d -o "$USER" /opt/sgk-production && git clone "$(git -C /opt/sgk-staging/app remote get-url origin)" /opt/sgk-production/app`
3. `cd /opt/sgk-production/app && git checkout --detach <reviewed main commit>`
4. Env: `cp deploy/env/production.env.example deploy/env/production.env && chmod 600 deploy/env/production.env && deploy/scripts/generate-secrets.sh deploy/env/production.env`,
   then fill ACME_EMAIL, SMTP_*, OTP_EMAIL_FROM, FIRST_ADMIN_*, BACKUP_OFFSITE_TARGET (or `DEFERRED`).
5. Backups: `sudo install -d -m 700 /var/backups/sgk-production && openssl rand -base64 48 | sudo tee /etc/sgk/production-backup.passphrase >/dev/null && sudo chmod 600 /etc/sgk/production-backup.passphrase`
6. `sudo deploy/scripts/check-env.sh production`
7. `sudo deploy/scripts/deploy.sh production` (no `--edge`), then `sudo deploy/scripts/bootstrap.sh production`
8. Edge env: `cp deploy/env/edge.env.example deploy/env/edge.env && chmod 600 deploy/env/edge.env`, copy the two
   `STAGING_GATE_*` lines from the staging env file, set ACME_EMAIL; `sudo deploy/scripts/edge.sh validate`
9. DNS A record `growthpartner` → VPS IPv4, then `sudo deploy/scripts/edge.sh switch`
10. `sudo deploy/scripts/smoke-test.sh production --edge && sudo deploy/scripts/launch-audit.sh production`
11. Backups: `sudo deploy/scripts/backup.sh production`; root crontab:
    `45 2 * * * cd /opt/sgk-production/app && deploy/scripts/backup.sh production >> /var/log/sgk-backup-production.log 2>&1`

## Rollback

- **Take production offline, keep staging:** `sudo deploy/scripts/edge.sh rollback` (staging's own Caddy serves again).
- **After a later release:** previous images, same database (releases without new migrations):
  `sudo env IMAGE_TAG=<previous tag> docker compose -f deploy/compose.yaml --env-file deploy/env/production.env up -d --no-deps --force-recreate api worker web`,
  then `echo <previous tag> | sudo tee deploy/.deployed-production` and `sudo deploy/scripts/smoke-test.sh production --edge`.
- **Release with migrations:** migrations are forward-only; going back means restoring the pre-migration backup that
  `deploy.sh` takes automatically (DEPLOYMENT-GUIDE §9, full restore) — owner approval only.

## Known gaps after launch (not blockers for V1, tracked)

- Automatic deletion for the retention periods; per-person data export/erasure tooling.
- Guest-notice confirmation on the booking form (privacy policy, guests section).
- Content-Security-Policy header for pages; external penetration test; edge (Caddy) rate limiting.
- OTP emails queued in the API process are lost if the API restarts mid-send (the partner requests a new code).
