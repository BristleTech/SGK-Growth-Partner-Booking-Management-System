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
| 8 | Production completely isolated from staging (own VPS, database, secrets, backups) |

Nothing in this runbook has been run. Each stage needs the owner's approval.

## What the code now enforces

- `APP_ENV=production` starts only with: email OTP over verified TLS, HTTPS links, Secure cookies, approved request
  limits, no test drivers or outbox files, and ClamAV scanning (`UPLOAD_SCAN_MODE=none` is refused on servers).
- Every upload is scanned before it is stored. Malware → field error, nothing stored, `UPLOAD_MALWARE_BLOCKED` in the
  security audit log. Scanner down / slow / error → 503 "Nothing was saved", nothing stored.
- `check-env.sh production` refuses: a staging env file or `sgk-staging` containers on the same server, staging
  hostnames / database / backup paths, an access gate, a missing off-server backup target, any `CHANGE_ME`.
- `launch-audit.sh production` fails while `/privacy` still contains `[CONFIRM` (the unapproved draft).

## Stage 0 — before anything is built (owner)

1. **Legal:** lawyer approves the privacy policy (Docs draft "SGK Growth Partner Privacy Policy (Draft for Legal
   Review)"). Developer replaces `apps/web/lib/privacy-policy.ts` with the approved text — no `[CONFIRM` left.
2. **Email:** a production sender mailbox on the SGK domain (e.g. `no-reply@shrigurukeshavprojects.com`) with SPF,
   DKIM and DMARC published. Send one staging code to an SGK inbox and confirm it lands in **Inbox**, not Spam.
3. **Off-server backups:** an SSH/rsync account at a different provider (e.g. a storage box), with its host-key
   fingerprint from the provider's panel.
4. **Server:** a new VPS for production only (≥ 4 GB RAM — ClamAV uses about 1.5 GB; staging-equivalent disk).
5. **Retention decision** (privacy policy): until automatic deletion is built, SGK deletes by hand on schedule.

## Stage 1 — prepare the production VPS (no public traffic yet)

Same hardening as staging (DEPLOYMENT-GUIDE §3): deploy user with sudo, SSH keys only, `PermitRootLogin no`,
ufw allowing 22/80/443 only, fail2ban, Docker Engine + Compose plugin, `rsync`, `openssl`.

```bash
sudo mkdir -p /opt/sgk-production && sudo chown "$USER" /opt/sgk-production
git clone <repo> /opt/sgk-production/app && cd /opt/sgk-production/app
git checkout --detach <reviewed, CI-green commit>
cp deploy/env/production.env.example deploy/env/production.env && chmod 600 deploy/env/production.env
deploy/scripts/generate-secrets.sh deploy/env/production.env       # fresh secrets; never copy staging's
# fill by hand: ACME_EMAIL, SMTP_*, OTP_EMAIL_FROM, FIRST_ADMIN_*, BACKUP_OFFSITE_TARGET (+ _PORT)
sudo install -d -m 700 /var/backups/sgk-production
sudo install -d -m 710 /etc/sgk
openssl rand -base64 48 | sudo tee /etc/sgk/production-backup.passphrase >/dev/null && sudo chmod 600 /etc/sgk/production-backup.passphrase
# store the passphrase in SGK's password manager NOW — backups cannot be restored without it
sudo ssh-keygen -t ed25519 -N '' -f /etc/sgk/production-offsite.key        # give the .pub to the backup account
ssh-keyscan -p <port> <backup host> | sudo tee /etc/sgk/production-offsite.known_hosts
sudo ssh-keygen -lf /etc/sgk/production-offsite.known_hosts                  # must match the provider's fingerprint
sudo deploy/scripts/check-env.sh production                                  # must print "OK for production"
```

## Stage 2 — DNS (owner approval)

`A growthpartner.shrigurukeshavprojects.com → <production VPS IPv4>` (TTL 300). Check with
`dig +short growthpartner.shrigurukeshavprojects.com` before Stage 3. `www` stays unset (decision 7).

## Stage 3 — first deployment (owner approval)

```bash
cd /opt/sgk-production/app
sudo deploy/scripts/deploy.sh production --edge      # images → Postgres, Redis, ClamAV (first start downloads
                                                     # signatures, up to 15 min) → migrations → app → smoke test
                                                     # (incl. EICAR detection) → HTTPS certificate
sudo deploy/scripts/bootstrap.sh production          # first Admin; then in the browser: authenticator, holidays,
                                                     # booking settings, staff accounts (MD, CEO, BDM, Reception)
# remove FIRST_ADMIN_* from deploy/env/production.env afterwards
```

## Stage 4 — backups and restore drill

```bash
sudo deploy/scripts/backup.sh production && sudo deploy/scripts/backup-offsite.sh production
# root crontab (sudo crontab -e), daily 02:30 IST:
# 30 2 * * * cd /opt/sgk-production/app && deploy/scripts/backup.sh production >> /var/log/sgk-backup.log 2>&1 && deploy/scripts/backup-offsite.sh production >> /var/log/sgk-backup.log 2>&1
```

Run the restore drill (DEPLOYMENT-GUIDE §9, with `production` in place of `staging`) once into `restore_check`.

## Stage 5 — go / no-go

```bash
sudo deploy/scripts/launch-audit.sh production      # required: 0 FAIL, 0 SKIP
```

Then in a browser, without a staging password: home, `/privacy`, register (one real SGK person, own documents and
consent), sign in with an emailed code (Inbox), book a cabin, Admin approves, Reception scans the QR pass, KYC viewer
opens. Go public only when all pass.

## Rollback

- **Before go-public:** stop the edge (`sudo env IMAGE_TAG=$(cat deploy/.deployed-production) docker compose -f
  deploy/compose.yaml --env-file deploy/env/production.env --profile edge stop caddy`). Nothing is public; fix and redeploy.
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
