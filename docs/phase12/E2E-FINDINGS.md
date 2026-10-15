# Phase 12 — Browser tests: findings, fixes and final verification

**Final result:** GitHub Actions run **38022874946** at `5803caa` (10 Oct 2026) — core test job and all 12 browser jobs
(Chromium, Firefox, WebKit × 1366x768, 1440x900, 834x1112, 390x844) passed. Per the CTO's review of the job logs, each
browser job showed 35 passed, 0 failed, 0 skipped, including both Reception journeys. Details in section 6.

## 1. Root cause of the GitHub CI browser-matrix failures (fixed — test infrastructure only)

Every browser test signed in by filling the whole 6-digit code into the first code box (`Digit 1`). Each box accepts
one character, so the browser kept only the first digit; the screen then refused to submit ("Enter the 6-digit code").
Partners stayed on the code screen and staff stayed on the authenticator screen, so the first sign-in in every spec
file failed and the rest of the file did not run. This was already true on `main` (`ac8b83e`, desktop job failed);
the browser tests had never had a passing run.

Fix (`apps/web/e2e/support/auth.ts`, used by all 13 spec files). No approved OTP, authenticator, session or lockout
rule is changed and there is no test-only bypass:

1. **Code entry** — focus `Digit 1` and type the six digits one by one (as a person does); the component moves between
   boxes. Each box is then checked for its digit.
2. **Authenticator setup key** — no fixed 500 ms wait. Wait for the second-factor page; on first-time setup wait until
   the key is shown and save that key (the server issues a new key on every setup visit, so an older saved key is never
   used there); after "Log in", wait until the app has left the second-factor page.
3. **Partner OTP** — record how many outbox codes the mobile has, ask for a code, and accept only a code added after
   that. If the request falls inside the approved 60-second wait before a new code, wait and ask again (a refused
   request creates no code and counts towards no limit), at most 75 seconds.

Local result right after this fix (`9597db0`; Chromium only — Firefox and WebKit cannot be downloaded in the sandbox),
fresh database per run, as in CI:

| Project | Passed | Failed | Not run | Failed at sign-in |
|---|---|---|---|---|
| chromium-1366x768 | 18 | 7 | 9 | 0 |
| chromium-1440x900 | 18 | 7 | 9 | 0 |
| chromium-834x1112 | 18 | 7 | 9 | 0 |
| chromium-390x844 | 18 | 7 | 9 | 0 |

Not run = 7 tests after a failure in a serial file + 2 Reception tests that skip by design when no slot is still
bookable today (runs were after office hours IST).

## 2. Application defects

| ID | Severity | Status | Defect |
|---|---|---|---|
| D-09 | S2 (suspected) | **Logged only** — change only after a real-device test proves it and the founder approves | Pasting the whole OTP / authenticator code, or SMS one-time-code autofill, may keep only the first digit: each code box has `maxLength={1}`, which browsers also apply to pasted text. `apps/web/components/OtpInput.tsx`. |
| D-10 | S2 accessibility | **Fixed** | `/book` date calendar: `role="grid"` held buttons directly (axe `aria-required-children`, critical). Now grid > row (7 column headers) > rows of gridcells, each holding the date button; same 7-column layout, cells and gaps. Tab still reaches every bookable date; arrow keys also move between bookable dates (←/→ day, ↑/↓ week); Enter chooses. axe: 0 serious/critical on `/book` at all four viewports; regression test `a11y-layout.spec.ts` "/book date calendar". |
| D-11 | S3 | **Fixed (2 of 3 parts); QR-revocation reason UNRESOLVED** | Admin booking History said "Cancelled by the partner" for an SGK Admin cancellation, and showed raw codes for events without a History label. Approved source: prototype Admin cancel = "Cancelled · <reason>" (actor shown beside it), partner cancel = "Cancelled by the partner". Fixed: staff cancellation reads "Cancelled"; events without a History label use the approved P11-16 plain-English labels (e.g. "Manual booking created", "QR pass issued", "QR pass revoked"). **Unresolved (founder: do not invent labels):** the QR-revocation reason is still shown as a code (`· CANCELLED`, `CHECKED_IN`, `NO_SHOW`, `RESCHEDULED`, `REPLACED`, `SENT_BACK_TO_LEADERSHIP`) — no approved wording exists. Regression test: `admin-ops.spec.ts` first test. |
| D-12 | S3 accessibility | **Fixed** | `/profile` (Growth Partner) had no H1. The partner's name is now the page's single H1 — same text, same look (bold 20px; screenshots before/after identical at 1366x768 and 390x844 apart from the registration timestamp). Regression: a11y sweep (one H1 on `/profile`) + check that the H1 is the partner's name. |
| D-13 | S3 accessibility | **Fixed** | `/admin/calendar` had no H1. Now a visually hidden H1 "Cabin calendar · <long date>" — the approved prototype's exact heading (`<h1 class="pr-sr">Cabin calendar · …</h1>`, V0.5 closure: "The cabin calendar now has its page heading"). No visible change. Regression: Admin sweep one-H1 check + H1 text check. |
| D-14 | S2 accessibility | **Fixed** | Horizontally scrollable areas were not keyboard-reachable at 390x844 (axe `scrollable-region-focusable`): `/admin/bookings` table, and — the same defect once the sweep could continue — the `/admin/reports` "Daily bookings" chart. Every Admin table wrapper is now a named, focusable region (`components/TableScroll.tsx`, named with the existing page/section heading — no new wording); the chart keeps its existing name and is focusable. Layout and scrolling unchanged. Regression: Admin sweep (axe) + keyboard check that the bookings table region is a Tab stop and scrolls with the arrow keys where it overflows. |
| D-15 | — | **Closed: test race, not an application defect** | Reproduced with tracing at 390x844 and 1366x768: right after "Open booking" (client-side navigation) the URL was still `/reception` and the only "Check in" match was the board card's button, so the test could click the board's button; the board then unmounted and its dialog with it. Not disabled or covered; no console errors (only blocked web fonts in the sandbox); with the corrected sequence `POST …/check-in` returns 200 and the dialog renders full-screen inside the viewport at both sizes. Fixed in the test only (`reception.spec.ts`: wait for the booking view before Check in). |

## 3. Test corrections (approved) and open test decisions

Corrected to the current approved screens (assertions kept, none removed): login.spec partner landing "Your account is
active"; availability.spec cell names `LOTUS …`; booking.spec slot locators anchored to the slot start (`^11:00 AM–`,
`^3:00 PM–`, `^4:00 PM–`) and the race test now uses one date bookable by both partners (the 4th bookable date differed
between partners because of each partner's own bookings, so the two were not racing for the same slot);
notifications.spec Reception lands on the Reception board (R24); qr-pass.spec exact reference text on the pass screen;
registration.spec Age field (`/^Age\*?$/`, not the consent text).

**Resolved (founder, Phase 10 / R24 is current):** `qr-pass.spec.ts:68` now asserts that Reception lands on the
Reception board, that its menu is exactly "Reception" and "Scan QR pass" (no Admin screens), and then verifies the pass
from Scan QR pass as before. The Phase 8 "Scan QR pass" landing is not restored.

**Fixed test-side items (this round):**
- `reception.spec.ts:104`: "Scan QR pass" is clicked in the menu (`.admin-bar nav`) — the board also has a Scan QR pass button.
- `reception.spec.ts:52` no longer skips: partner C already had a booking today, created by `leadership.spec.ts` (the CEO
  "suggest another slot" test picks the first offered option, which is today while today still has open slots, and partner
  C accepts it), so the one-booking-per-day rule left C nothing to book. `reception.spec.ts` now uses two partners no other
  spec uses (D 9000000004, E 9000000005; created in CI like A–C). The rule is unchanged. The tests still skip, with a
  reason, only when no slot is bookable today at all (Sunday, holiday, after the last slot).
- `reporting.spec.ts`: `getByLabel('Cabin', { exact: true })` — the new region name "Slot utilisation (all cabins)" (D-14)
  also contains "cabin".
- `a11y-layout.spec.ts` keyboard-only test (written in Phase 12, first run now): finds the mobile field by its label (it is
  `tel-national`, not `tel`); checks the focus ring where the design draws it (the `.input-group` wrapper around the +91
  field); the approved code screen does not auto-focus, so the test Tabs to "Digit 1" and checks its focus ring.
  Auto-focus on the first code box is an optional enhancement for the founder, not a defect.

## 4. Local Chromium results (fresh database per run)

At `40af458` (daytime run):

| Project | Passed | Failed | Skipped | axe serious/critical (26 screens) |
|---|---|---|---|---|
| chromium-1366x768 | 35 | 0 | 0 | 0 |
| chromium-1440x900 | 35 | 0 | 0 | 0 |
| chromium-834x1112 | 35 | 0 | 0 | 0 |
| chromium-390x844 | 35 | 0 | 0 | 0 |

Screens scanned at each viewport: `/login`, `/register`, `/staff/login`; partner `/dashboard`, `/book`, `/bookings`,
`/notifications`, `/profile`; Admin `/admin`, bookings, new booking, calendar, partners, guests, settings, inbox,
notification log, reports, audit, system, `/reception`, `/scan`; Reception `/reception`, `/scan`; leader `/leader`,
`/leader/notifications`. Firefox and WebKit run only in GitHub CI (they cannot be downloaded in this sandbox).

At `5803caa` (latest local run, after the last bookable slot of the day, IST): 33 passed, 0 failed, 2 skipped at each of
the four viewports — the two Reception journeys skipped by design with their reason shown ("No slot is still bookable
today (IST)"). They were exercised and passed in the GitHub Actions run (section 6).

## 5. Cross-browser fixes after the first full CI runs (test-only)

| Commit | Browser | Cause | Fix |
|---|---|---|---|
| `09c2635` | Firefox | `/book` calendar counted before the month's dates loaded; partner sign-in cancelled by an immediate navigation | wait for one date button per day of the requested month; wait for "Your account is active" before navigating |
| `9e98e7c` | WebKit | sweep re-loaded the page the role had just landed on; Next.js's same-URL `history.replaceState` interrupted it | wait for the landing page; skip the reload only when already on that route (every screen still checked) |
| `b370e21`, `cf8d77e`, `5803caa` | Firefox (and hardening) | search-then-click opened the first "Review" link of a possibly unfiltered list | open the row whose reference / mobile matches exactly; assert the opened record |
| `0403c4c` | WebKit | navigation started while `/account` was still redirecting the Admin to `/admin`; calendar date typed before hydration | wait for the Admin landing; wait for the calendar's first load and the chosen date's load |

No application code, business rule or assertion was weakened in these fixes; no fixed sleeps were added.

## 6. GitHub Actions verification — run 38022874946 at `5803caa`

| Job | 1366x768 | 1440x900 | 834x1112 | 390x844 |
|---|---|---|---|---|
| Chromium | pass | pass | pass | pass |
| Firefox | pass | pass | pass | pass |
| WebKit | pass | pass | pass | pass |

Core `test` job (typecheck, 386 API tests, production build): pass. Each browser job's test summary: 35 passed, 0 failed,
0 skipped; `reception.spec.ts:57` and `reception.spec.ts:109` passed (job logs reviewed by the CTO; the logs and report
artifacts are not readable from the development sandbox). Browser jobs ran 09:39–09:57 IST on Saturday 10 Oct 2026.

## 7. Still open

- D-09 (OTP paste / SMS autofill) — logged only; real-device verification in Phase 13 UAT, then a founder decision.
- D-11 remainder — QR-revocation reason codes (`CANCELLED`, `CHECKED_IN`, `NO_SHOW`, `RESCHEDULED`, `REPLACED`,
  `SENT_BACK_TO_LEADERSHIP`) still shown as codes; no approved wording exists, none invented.
- `reception.spec.ts` needs a slot still bookable today (IST): on Sundays, holidays or after the last slot it skips by
  design, with its reason shown. A release-validation run must be made during business hours and checked for skips.
