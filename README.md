# SGK-Growth-Partner-Booking-Management-System
SGK Growth Partner onboarding, booking and management platform

# SGK Growth Partner Booking Management System

Cabin booking platform for Shri Gurukeshav Projects' Growth Partners.

**Status: Phase 11 — Reports and audit viewer** (on top of Phases 1–10): the V0.5 Admin Dashboard (Admin landing page) with today's Actual and Reserved utilisation; Reports M1–M17 from read-only `reporting` views (5-second timeout, 366-day cap, no export); a read-only Audit log (exact action codes; submitted searches and opened records are recorded); System health with job-run history (90 days) and a detect-only reconciliation job. Phase 10: Reception board (Expected / In meeting / Done), search, Reception booking view, check-in (MANUAL_SEARCH or QR_SCAN; QR pass revoked in the same step), manual no-show after the grace period, completion with outcome and follow-up, and the partner 10-minute end alert. Phase 9: in-app notifications for partners, Admins and leaders (bell, list, mark read, open → the related page under its normal access rules); a read-only Admin notification log; SMS / WhatsApp / email built behind a provider-independent interface but inactive (every such row is recorded as Skipped · Channel inactive; no provider is called). Notification rows are written in the same database transaction as the action that causes them. Phase 8: a signed, opaque QR pass is issued when a booking is confirmed and revoked when it stops being Confirmed (enforced by PostgreSQL); partners view it on screen; Admin and Reception scan and verify it (verification only). Run `npm run qr:backfill --workspace apps/api` once after deploying Phase 8. Phase 7: Admin cancel with reasons, manual booking for active partners, Admin edits, direct cabin/slot moves, reschedule by partner or Admin (new linked booking; original stays held until SGK confirms), the read-only guest directory, and the PRD booking tabs. Phase 6: Admin Booking Requests (send to the leader, 8-point confirmation, reject), the MD / CEO / BDM inbox (approve, reject, suggest another slot with a 24-hour hold), partner accept / decline, "For information", and cross-year references. No QR or notifications yet. Phase 5: the 5-step booking flow with a 5-minute hold, multiple guests, special requirements, Booking References, one booking per day, withdraw, and a Redis + BullMQ worker (`npm run start:worker --workspace apps/api`) that expires holds and unanswered requests. Phase 4: The server-side availability engine (IST), Admin cabin calendar with one-cell blocks, holidays and booking settings. Phase 3: Growth Partners register
with OTP, profile picture and at least 2 KYC documents; Admin reviews, views KYC (view-only, audited), activates
(GP ID issued) or rejects with a reason; rejected partners can correct and resubmit. Files are stored privately and
encrypted. No bookings, holds, partner booking screens, leadership, notification or other later-phase features exist yet.

## What Phase 1 contains

- `apps/api` — NestJS backend: PostgreSQL connection, version-controlled migrations,
  master data (5 GP cabins, 7 fixed slots, 3 non-bookable periods, 29 categories),
  a health check, and automated tests.
- `apps/web` — Next.js frontend skeleton (one placeholder page).
- `docs/` — the approved Database Schema & API Contract V1.2 and a pointer to the project instructions.

The only bookable resource in this system is **Date + GP Cabin + Fixed Slot**. There are no leader rooms.
All dates and times are India Standard Time (IST).

## Run it locally

Requires Node.js 22 and PostgreSQL 16 (or Docker).

```bash
docker compose up -d            # local PostgreSQL with sgk_dev and sgk_test databases
cp .env.example .env            # then export the variables in your shell
npm install
DATABASE_URL=postgresql://sgk:sgk_local@localhost:5432/sgk_dev npm run db:migrate
TEST_DATABASE_URL=postgresql://sgk:sgk_local@localhost:5432/sgk_test npm test
npm run build
```

Tests always rebuild the separate `sgk_test` database; they never touch `sgk_dev` or production.

### Phase 2 set-up (development)

```bash
# one-time: the first Admin (password is read from the environment, minimum 12 characters)
FIRST_ADMIN_PASSWORD='...' npm run create-first-admin --workspace apps/api -- --name "Full Name" --email admin@example.com
# forgotten staff password (run on the server; add --reset-authenticator if the phone app was lost too)
NEW_STAFF_PASSWORD='...' npm run reset-staff-password --workspace apps/api -- --email admin@example.com
# development/test only: a test Growth Partner, until registration exists (Phase 3)
npm run create-test-partner --workspace apps/api -- --mobile 9876543210 --name "Test Partner" --active
```

Partner OTP codes are printed in the API log (test mode). Staff who need the authenticator app set it up
on their first login at `/staff/login`. Browser tests: `npm run test:e2e --workspace apps/web` (servers running).


## QR signing keys (Phase 8)

- `QR_SIGNING_KEYS` holds one or more `version:base64key` pairs (each key ≥ 32 random bytes); `QR_SIGNING_ACTIVE_VERSION` picks the key used for new passes.
  Keep them in the hosting provider's secret store — never in Git, source code, logs or tickets.
- Rotation: add `2:<new key>` alongside `1:<old key>`, set `QR_SIGNING_ACTIVE_VERSION=2`, redeploy. Old passes keep verifying while key 1 is present;
  remove key 1 only after every pass signed with it has passed its meeting day.
- `PUBLIC_WEB_URL` is the base of the link inside each QR and must be `https://` in staging and production.

## Deployment (Phase 13 — prepared, not deployed)

Container images, Docker Compose, Caddy (HTTPS), environment templates and deployment / backup scripts for one
Hostinger VPS per environment are in `deploy/`. Read `docs/phase13/DEPLOYMENT-GUIDE.md` first. Staging and production
use separate servers, env files and secrets; production is refused until production OTP delivery is approved.
Partner OTP codes are emailed (SMTP over TLS) only to the partner's verified email address; staging refuses test mode.
`GET /api/v1/health` returns 200 only when PostgreSQL and Redis are reachable (503 otherwise).
