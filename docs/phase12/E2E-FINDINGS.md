# Phase 12 — Browser tests: sign-in fix and findings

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

Local result (Chromium; Firefox and WebKit cannot be downloaded in the sandbox), fresh database per run, as in CI:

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
| D-13 | S3 accessibility | **Logged — not fixed (new, awaiting approval)** | `/admin/calendar` has no H1 (all four viewports). Found once the Admin screen sweep could run; it stops the rest of the Admin, Reception and leader accessibility sweep. |
| D-14 | S2 accessibility | **Logged — not fixed (new, awaiting approval)** | `/admin/bookings` at 390x844: the scrollable table wrapper (`.table-wrap`) cannot be reached by keyboard (axe `scrollable-region-focusable`, serious). Other viewports: 0 findings. |
| D-15 | suspected | **Logged — needs investigation** | Reception booking view at 390x844: after "Check in" the check-in dialog ("Photo ID verified") did not appear within 86 s (`reception.spec.ts:104`). Not yet confirmed as an application defect; desktop check-in is not reached by this test (see section 3). |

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

**Open test-side items (not changed):** `reception.spec.ts:104` clicks `getByRole('link', { name: 'Scan QR pass' })`, which
now matches both the menu link and a board button (fails at 1366/1440/834). `reception.spec.ts:52` skips because it
could not create a booking for partner C today (data dependency on earlier tests) — to be reviewed.

## 4. Local results (Chromium, fresh database per run) — after D-10, D-11, D-12 and the Reception test update

| Project | Passed | Failed | Not run | Failures |
|---|---|---|---|---|
| chromium-1366x768 | 30 | 2 | 3 | D-13 `/admin/calendar` H1 · `reception.spec:104` link locator |
| chromium-1440x900 | 30 | 2 | 3 | same |
| chromium-834x1112 | 30 | 2 | 3 | same |
| chromium-390x844 | 30 | 2 | 3 | D-14 `/admin/bookings` (axe) · `reception.spec:104` (D-15, dialog) |

Passing at all four: D-10 calendar test, partner screen sweep incl. `/profile` (D-12), Reception QR-pass test (R24),
QR phone-link test. axe serious/critical = 0 on `/login`, `/register`, `/staff/login`, `/dashboard`, `/book`, `/bookings`,
`/notifications`, `/profile`, `/admin`, and `/admin/bookings` (except D-14 at 390x844). Not run: a11y Reception/leader
and keyboard tests (after the Admin sweep failure) and `reception.spec:52` (skips, see section 3).
