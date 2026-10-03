# SGK Growth Partner Booking Management System

Cabin booking platform for Shri Gurukeshav Projects' Growth Partners.

**Status: Phase 1 — foundation only.** No registration, login, booking, admin, leadership,
reception, notification or QR features exist yet. They arrive in later, separately approved phases.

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
