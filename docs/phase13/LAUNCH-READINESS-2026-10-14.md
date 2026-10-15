# Launch readiness review — staging VPS, 2026-10-14

Prepared on the staging VPS (`/opt/sgk-staging/app`, user `sgkadmin`, no Docker group, sudo needs a password) without
changing the running deployment. **Verdict: production is NOT ready**; staging is up and gated, but its edge
configuration currently breaks three application features and the rate-limiting release is not deployed.

## 1. What was verified, and how

| Item | Result | Evidence |
|---|---|---|
| `phase13/rate-limiting` tip | `f68c659` (audit script) on top of `0e6bca5` (rate limiting) on top of `5a61580` | fetched with the server's deploy key; both commits SSH-signed (signature not verifiable locally: no allowed-signers file) |
| Audit script | read in full before running; read-only (read-only psql session, Redis reads, TLS handshake to SMTP only, POST to `request-otp` stopped by the gate with 401) | ran the exact Git blob (`sha256 c35bd43b…`) with `bash -c`; nothing written to the checkout |
| Running code | API + web images tagged `responsive-5a61580` (started 2026-10-13 08:15 UTC); web build contains the `5a61580` responsive CSS; API has **no** rate-limit module; API `trust proxy = loopback` | read-only from `/proc/<pid>/root` of the app processes (same uid) |
| Checkout | `fcab91f` (`phase13/email-otp`), one commit behind the running images; `5a61580` was never checked out here (reflog) → the running images were built outside `deploy.sh` | `git reflog`, `deploy/.deployed-staging` |
| Uncommitted | QR "Copy QR pass link" button (not in the running build); Caddyfile security headers (**live**: Caddy was reloaded with it); untracked `Caddyfile.staging.pre-security-headers` = identical to committed version | `git diff`, public response headers |
| Ports | public: 22, 80, 443 only; 3000/4000/5432/6379, Caddy admin 2019 on 127.0.0.1 only | `ss -ltn` |
| SSH | `PermitRootLogin no`, `PasswordAuthentication no` (drop-in `00-sgk-hardening.conf` wins) | sshd config files |
| Services (host view) | dockerd, fail2ban, ufw (service), monarx agent running; Postgres/Redis up since 2026-10-11, Caddy since 2026-10-11 | `systemctl`, `ps` |
| Edge | HTTPS valid until 2027-01-09 (Let's Encrypt), HTTP→HTTPS 308, pages and sign-in 401 without tester password, `/robots.txt` disallows all, no `Server` header, `X-Robots-Tag` set | `curl`, `openssl` |
| SMTP | all SMTP variables set, mode `email`, TLS certificate of smtp.hostinger.com:465 verifies | audit |
| Disk / memory | 7 % of 96 GB used; 6.4 GiB memory available | `df`, `free` |

Not verifiable without root / Docker (BLOCKED): container health and restart counts, applied migrations, Redis
persistence and eviction policy, logs (incl. OTP-leak check), ufw rules, root's crontab, backup folder contents and
off-server copy. The backup folder was last modified 2026-10-13 21:30:01 UTC (03:00 IST), consistent with a daily job.

## 2. Findings

### F1 — HIGH: the live (uncommitted) Caddy headers override the application's own headers
The block `header { -Server … X-Frame-Options "DENY" … }` is deferred (because of `-Server`) and therefore *replaces*
upstream values. Proven on the live server: the API answers `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`
locally, but the public edge returns `DENY` and `strict-origin-when-cross-origin`. Consequences on staging now:
- **Reception → Scan QR pass**: the page sends `Permissions-Policy: camera=(self)`; the edge sends `camera=()`, which
  makes browsers refuse the camera. (The uncommitted "Copy QR pass link" button may be a workaround for this.)
- **Admin KYC viewer** frames `/api/v1/files/…` (API: `SAMEORIGIN`, CSP `frame-ancestors 'self'`); `DENY` blocks it.
- **QR pages** (`/p/…`, `/scan`, `/bookings/:ref/pass`) lose `no-referrer` (TS: QR links must not leak).
Fix prepared (F1-fix): headers kept, but as defaults (`?Header`), so the application's values win.
Needs a tester login to confirm the first two in a browser (gate password not available to this review).

### F2 — HIGH: request limits (rate limiting) are not deployed
`0e6bca5` is tested in CI (reported 14/14) but the running API predates it. Staging sign-in and registration currently
rely only on per-account OTP rules and the tester gate.

### F3 — MEDIUM: deployment provenance
The running image tag `responsive-5a61580` is not a tag `deploy.sh` produces (it uses the 12-char HEAD sha), the commit
was never checked out on the server, and the checkout is at `fcab91f`. The live Caddyfile is an uncommitted edit.
What runs cannot be reproduced from Git as it stands. Next deploy must go through `deploy.sh` from a clean, pushed commit.

### F4 — MEDIUM: Caddyfile is bind-mounted as a single file
`./caddy/Caddyfile.staging:/etc/caddy/Caddyfile:ro`. `git checkout` replaces the file (new inode); the running
container keeps seeing the old one, and `caddy reload` would reload the *old* content. After any Caddyfile change from
Git, recreate the Caddy container (seconds of downtime). Longer term: mount the `caddy/` directory instead.

### F5 — MEDIUM: audit script gives false results without root
Run as a normal user it reported every service "not running" and **passed** "no one-time codes in the API log" without
reading any log; under `sudo` its git calls would hit git's "dubious ownership" refusal. Fix prepared (F5-fix).

### F6 — LOW: QR "Copy QR pass link" (uncommitted, reviewed, not altered)
Works technically (`pass.link` exists; `/scan` accepts a pasted link; clipboard needs HTTPS, which staging has; patch
applies cleanly on `f68c659`). But it contradicts the approved Phase 8 decision on the same page — *"On-screen only: no
download, save or print (Q5). The link itself is never shown as text."* — because it lets the bearer link be copied
and forwarded. Needs an owner decision; if F1 was the reason for it, F1-fix may make it unnecessary. Minor: JSX
indentation is off by one level. Not included in the prepared branch.

### F7 — LOW: `FIRST_ADMIN_PASSWORD` is still in `staging.env`
Bootstrap is done; the password should be removed from the env file (and rotated if it was ever shared) — owner action.

### F8 — INFO: backup directories are root-owned
`/var/backups/sgk-staging` (root, 700) and `/etc/sgk` (root:sgkadmin, 710) differ from the guide (`chown $USER`), so
backups run as root and the operator cannot inspect them without sudo. Fine if intentional; document it.

### F9 — HIGH (found 2026-10-15, fixed on this branch): backup verification failed on every real backup
Root audit 2026-10-15: `backup.sh --verify` on the newest backup (checksums OK) stopped with `error writing output
file` / "database dump … cannot be decrypted or read". Cause: the check piped the decrypted dump into
`pg_restore --list`, which reads only the table of contents and exits; with `pipefail` (lib.sh) openssl's broken pipe
failed the check for any dump larger than a pipe buffer (staging: 606 KB). CI never saw it (its database is tiny).
Consequences: nightly backups were written but always "failed" verification (cron output goes to a log file), and
`deploy.sh` — which takes a verified backup before migrations — would have stopped at that step. Reproduced with real
PostgreSQL 16.15: openssl exit 1, pg_restore exit 0. Fix: `pg_restore -f /dev/null` reads every table's data
(nothing is written anywhere); verification moved to `deploy/scripts/backup-verify.sh`; new test
`deploy/tests/backup-verify.test.sh` (12 cases, in CI). The existing staging backups still need the fixed check run
against them (read-only) before deployment.

## 3. Launch blockers

Staging (before UAT continues):
1. Deploy F1-fix to the edge (recreate Caddy) and confirm camera scanning and the KYC viewer in a browser.
2. Deploy the rate-limiting release (`f68c659` + this branch) through `deploy.sh`.
3. Resolve the uncommitted changes on the server (F3/F6) — `deploy.sh` refuses a dirty checkout.
4. Run `sudo deploy/scripts/launch-audit.sh staging` with zero FAIL and zero SKIP.
5. Confirm one code email lands in an SGK test inbox (Inbox, not Spam) — owner, real email.

Production (additionally; none can be closed by this review):
6. `APP_ENV=production` is refused by the application until partner OTP production delivery is approved (Phase 14).
7. Production KYC storage provider (P3-8) and virus scanning (P3-20) are open.
8. Off-server backup copy not configured/verified; restore drill (guide §9) not evidenced.
9. Edge rate limiting deferred (decision B, Phase 14); booking notifications have no provider.
10. Production server, DNS, secrets, Caddyfile.production deployment and a full audit have not been done.
11. F7 cleanup; decide Docker access policy (who can read secrets via `docker inspect`).

## 4. Prepared branch `phase13/launch-hardening` (local only, not pushed)

Based on `origin/phase13/rate-limiting` (`f68c659`):
- **F1-fix** `deploy/caddy/Caddyfile.staging`, `deploy/caddy/Caddyfile.production`: security headers as `?` defaults;
  full set on Caddy's own error responses.
- **F5-fix** `deploy/scripts/launch-audit.sh`: SKIP (never PASS/FAIL) when Docker, firewall, backup folder or root's
  crontab are not readable; summary says the audit is incomplete; git `safe.directory` under sudo; root/SUDO_USER/
  `/etc/cron.d` backup schedule; ufw state when root; new edge check that the API's own `X-Frame-Options` survives.
- Guide §8b note on running the audit with sudo; this report.

Tests run here: `bash -n` on the audit script; the patched audit run (non-root) against the live server — new header
check FAILs on today's edge as intended, 7 checks SKIP. Not run (BLOCKED: no Node on the host, no Docker access): unit /
E2E suites, `caddy validate`, root code paths of the audit. CI must run on the branch after it is pushed.

## 5. Deployment plan (staging; owner runs it, with sudo)

```bash
cd /opt/sgk-staging/app
# 0. Baseline (read-only) and record the rollback point
sudo deploy/scripts/launch-audit.sh staging
sudo docker image ls sgk-api; sudo docker image ls sgk-web          # expect :responsive-5a61580 (rollback images)
PREV_TAG=$(cat deploy/.deployed-staging)                            # responsive-5a61580
# 1. Fresh verified backup, copy it off the server
sudo deploy/scripts/backup.sh staging
# 2. Set uncommitted work aside (nothing is lost)
git diff > ~/sgk-uncommitted-$(date +%Y%m%d).patch
git stash push -m "pre-launch-hardening: QR copy link + live Caddy headers"
# 3. Check out the reviewed, pushed and CI-green commit
git fetch origin phase13/launch-hardening && git checkout --detach <reviewed sha>
# 4. Validate the new Caddyfile before it goes live (dummy values; nothing is served)
H=$(sudo docker run --rm caddy:2 caddy hash-password --plaintext dummy)
sudo docker run --rm -v "$PWD/deploy/caddy/Caddyfile.staging:/c:ro" -e SITE_ADDRESS=example.test -e ACME_EMAIL=a@example.test \
  -e WEB_PORT=3000 -e STAGING_GATE_USER=u -e STAGING_GATE_HASH="$H" caddy:2 caddy validate --config /c --adapter caddyfile
# 5. Deploy the application (backup + migrations check + integrity + smoke test; no new migrations in this release)
sudo deploy/scripts/deploy.sh staging
# 6. Edge: recreate Caddy so it reads the new file (single-file bind mount, F4); a few seconds of downtime
sudo env IMAGE_TAG="$(cat deploy/.deployed-staging)" docker compose -f deploy/compose.yaml --env-file deploy/env/staging.env \
  --profile edge up -d --force-recreate caddy        # compose needs IMAGE_TAG set even for caddy
# 7. Verify
curl -sI https://growthpartner-staging.shrigurukeshavprojects.com/api/v1/health | grep -i x-frame-options   # SAMEORIGIN
sudo deploy/scripts/launch-audit.sh staging                                                              # 0 FAIL, 0 SKIP
```
Browser checks (tester login): Reception → Scan QR pass asks for the camera; Admin → partner → KYC document opens in
the viewer; a partner sign-in through HTTPS records the real visitor address (audit §5); one code email arrives.

## 6. Rollback plan

No schema change in this release, so rollback is images and files only.
```bash
cd /opt/sgk-staging/app
# Application → previous images
sudo env IMAGE_TAG="$PREV_TAG" docker compose -f deploy/compose.yaml --env-file deploy/env/staging.env \
  up -d --no-deps --force-recreate api worker web
echo "$PREV_TAG" | sudo tee deploy/.deployed-staging
# Code and edge → previous checkout and the previously live Caddy headers
git checkout phase13/email-otp && git stash pop
sudo env IMAGE_TAG="$(cat deploy/.deployed-staging)" docker compose -f deploy/compose.yaml --env-file deploy/env/staging.env \
  --profile edge up -d --force-recreate caddy        # compose needs IMAGE_TAG set even for caddy
sudo deploy/scripts/smoke-test.sh staging --edge
```
Request-limit counters in Redis (`sgk:rl:v1:*`) expire by themselves within an hour; no cleanup needed. Database
restore (guide §9) only if data was damaged, with owner approval.
