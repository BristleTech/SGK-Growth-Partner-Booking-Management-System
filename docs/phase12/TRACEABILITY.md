# Phase 12 — Traceability matrix

Requirement → proof. API tests are in `apps/api/test/` (Jest, run on every full suite). Browser tests are in
`apps/web/e2e/` (Playwright, GitHub CI: Chromium, WebKit, Firefox × 1366×768, 1440×900, 834×1112, 390×844).
Status: **Covered** = at least one passing test proves it · **Covered (API)** = time-dependent, proven with a controlled
clock; not reproducible in a real-time browser run · **Phase 13/14** = belongs to staging / production by approved plan.
Browser proof verified by GitHub Actions run 38022874946 at `5803caa` (10 Oct 2026): all 12 browser jobs passed; per the
CTO's review of the job logs, each showed 35 passed, 0 failed, 0 skipped.

## PRD acceptance criteria (PRD §38)

| AC | Requirement | API proof | Browser proof | Status |
|---|---|---|---|---|
| AC-01 | No activation without registration / KYC | registration, admin-partners, resubmit-profile | registration | Covered |
| AC-02 | Inactive partner cannot book | availability, booking-flow, rbac-matrix (GP_NOT_ACTIVE on every booking address) | — | Covered |
| AC-03 | Exactly 5 cabins | master-data, schema-guard, integrity SEED-1 | — | Covered |
| AC-04 | Exactly 7 slots per day | master-data, cabin-slot-grid, integrity SEED-1 | — | Covered |
| AC-05 | 35 cabin-slots per day | cabin-slot-grid, reports (available cells) | admin calendar (a11y-layout) | Covered |
| AC-06 | Only Surya has a presentation screen | master-data, booking-flow (special requirement rule) | — | Covered |
| AC-07 | Every booking has a guest | booking-flow, integrity DI-03 | booking | Covered |
| AC-08 | Guest name / mobile mandatory | booking-flow, ops-admin (edits), security (input abuse) | booking | Covered |
| AC-09 | Four decision-maker options | booking-flow, workflow-routing | booking | Covered |
| AC-10 | Routing is exact | workflow-routing, integrity DI-04 | leadership, frozen-journeys | Covered |
| AC-11 | No leader acts on another's request | workflow-routing, rbac-matrix, security (IDOR), integrity DI-05/06 | leadership (CEO sees only own) | Covered |
| AC-12 | No specific person bypasses leadership | workflow-routing | leadership | Covered |
| AC-13 | No premature confirmation | workflow-routing (8 checks), integrity DI-07 | leadership | Covered |
| AC-14 | No duplicate Date + Cabin + Slot | booking-race, stress-race (50 partners), integrity DI-01 | availability (race) | Covered |
| AC-15 | Cancellation releases the resource | booking-cancel-expiry, ops-admin, integrity DI-12 | booking, admin-ops | Covered |
| AC-16 | Expiry releases the resource | booking-cancel-expiry, workflow-suggest, integrity DI-12 | — (time-dependent; no browser proof) | Covered (API only) |
| AC-17 | Alternative-slot hold works | workflow-suggest, workflow-race | leadership (accept / decline) | Covered |
| AC-18 | Reception search by the required identifiers | reception (all six keys), security (injection) | reception | Covered |
| AC-19 | QR can be scanned | qr-pass (real QR image decodes), qr-race | qr-pass, reception | Covered |
| AC-20 | Check-in works | reception, reception-race, stress-race | reception | Covered |
| AC-21 | Completion works | reception, reception-race | reception | Covered |
| AC-22 | KYC is Admin-only | admin-partners, rbac-matrix, security | registration | Covered |
| AC-23 | Audit trail exists | audit, audit-health, every feature suite | reporting (audit log) | Covered |
| AC-24 | Production authentication | auth-gp, auth-staff, sessions, security (CSRF, config refusals) | login | Covered (real SMS OTP: Phase 13/14) |
| AC-25 | Responsive / accessibility | — | a11y-layout (one H1, no horizontal overflow, axe-core serious/critical = 0 on 26 screens, keyboard-only sign-in with visible focus, `/book` calendar grid and arrow keys) — passed in all 12 jobs, 3 browsers × 4 viewports (run 38022874946). Per-screen axe reports reviewed in local Chromium; in CI the evidence is the pass result of the same assertions | Covered |
| AC-26 | Critical background jobs correct | booking-cancel-expiry, workflow-suggest, notif-lifecycle, audit-health (job runs, reconciliation) | reporting (System health) | Covered |

## PRD sections

| § | Section | Proof |
|---|---|---|
| 01–04 | Purpose, roles, cabin model, fixed slots | master-data, cabin-slot-grid, rbac, rbac-matrix |
| 05–09 | Registration, KYC, categories, activation, profile | registration, admin-partners, resubmit-profile, security (upload abuse) |
| 10–13 | Booking rules, cannot book alone, booking form, review hold | booking-flow, booking-race, availability, availability-month-equivalence |
| 14–17 | Decision makers, routing, no specific person, leadership flow | workflow-routing, workflow-race; E2E leadership, frozen-journeys (MD, BDM) |
| 18 | Status model (13 statuses) | booking-flow, workflow-*, ops-*, reception; integrity rules |
| 19 | Admin operational confirmation (8 checks) | workflow-routing |
| 20 | Alternative slot | workflow-suggest; E2E leadership |
| 21–23 | Cancellation, expiry, reschedule | booking-cancel-expiry, ops-admin, ops-reschedule, ops-race, stress-race (D-07) |
| 24 | Reception | reception, reception-race; E2E reception |
| 25 | QR pass | qr-pass, qr-race; E2E qr-pass |
| 26 | Meeting completion | reception |
| 27 | Notifications | notif-lifecycle, notif-matrix, notif-race, stress-race (2,000 dispatch) |
| 28 | Admin modules | ops-admin, reports (dashboard), audit-health; E2E admin-ops, reporting |
| 29 | Configurable settings | blocks-settings, reception (grace) |
| 30 | Database-level booking protection | booking-race, schema-guard, integrity DI-01 |
| 31 | Core entities | schema-guard (table list) |
| 32 | Security & KYC | security, rbac-matrix, sessions, admin-partners |
| 33 | Reports | reports (M1–M17 exact values) |
| 34–35 | UX, accessibility | approved screens (Phases 1–11); E2E a11y-layout |
| 36 | Production gaps | Phase 13/14 items (see below) |
| 37 | Open business decisions | D01–D07: configuration decisions for Phase 13/14 |
| 38 | Acceptance criteria | table above |
| 39 | Development sequence | Control Sheet phases 1–11 complete |

## Frozen V0.5 journeys (TS §42)

| Journey | Browser test | Note |
|---|---|---|
| Register → KYC → Pending; Admin → Activate | registration | |
| OTP login | login, a11y-layout (keyboard) | |
| Book cabin; Lose slot race | booking, availability | |
| Admin review; No-specific-person; Admin confirmation | leadership | |
| CEO approval | leadership | |
| MD approval; BDM approval | frozen-journeys | added in Phase 12 |
| Alternative slot | leadership (accept, decline) | |
| QR; Reception search; Check-in; Complete | qr-pass, reception | |
| Cancel; Reschedule; Admin block | booking, admin-ops, availability | |
| Expire; 10-minute alert; No-show | — | Covered (API): clock-dependent (booking-cancel-expiry, reception) |

## Gaps and notes

- **Control Sheet "first development task" — list cabins / list slots addresses:** no stand-alone addresses were built in
  Phase 1; cabin and slot data is served through the availability and Admin calendar addresses, and master data is
  proven by master-data / cabin-slot-grid tests. Recorded as *covered differently*; for founder review.
- **General rate limiting (TS §37):** founder decision = Option B — at the hosting edge (reverse proxy / WAF) in Phase 14;
  required before production security sign-off. OTP throttling and staff lockout exist and are tested.
- **Production load readiness:** sandbox results are indicative (1-CPU shared sandbox); Phase 13 staging is binding.
- **D-11 remainder:** QR-revocation reason codes are still shown as codes in booking History; wording awaits approval.
- **D-09:** real-device verification of OTP paste / SMS one-time-code autofill — Phase 13 UAT.
- **Dependencies:** 4 moderate production findings remain open (NestJS chain incl. `file-type`); fix needs a NestJS major
  upgrade (founder decision).
- **Phase 13/14:** real SMS/WhatsApp/email and OTP providers, production file storage, external penetration test,
  real-phone QR scan, production backups and monitoring, DPDP review (D06), hosting, domain and HTTPS.
