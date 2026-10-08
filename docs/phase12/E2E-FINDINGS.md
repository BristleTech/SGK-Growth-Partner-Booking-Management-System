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
| D-11 | S3 | **Fixed (2 of 3 parts); 1 part needs a wording decision** | Admin booking History said "Cancelled by the partner" for an SGK Admin cancellation, and showed raw codes for events without a History label. Approved source: prototype Admin cancel = "Cancelled · <reason>" (actor shown beside it), partner cancel = "Cancelled by the partner". Fixed: staff cancellation reads "Cancelled"; events without a History label use the approved P11-16 plain-English labels (e.g. "Manual booking created", "QR pass issued", "QR pass revoked"). **Open:** the QR-revocation reason is still shown as a code (`· CANCELLED`, `CHECKED_IN`, `NO_SHOW`, `RESCHEDULED`, `REPLACED`, `SENT_BACK_TO_LEADERSHIP`) — no approved wording exists. Regression test: `admin-ops.spec.ts` first test. |
| D-12 | S3 accessibility | **Logged — awaiting approval** | `/profile` (Growth Partner) has no H1 (the name is bold text; sections are H2), failing the one-H1-per-screen check at all four viewports. Likely fix: render the name as the H1 with the same look (no wording change). |

## 3. Test corrections (approved) and open test decisions

Corrected to the current approved screens (assertions kept, none removed): login.spec partner landing "Your account is
active"; availability.spec cell names `LOTUS …`; booking.spec slot locators anchored to the slot start (`^11:00 AM–`,
`^3:00 PM–`, `^4:00 PM–`) and the race test now uses one date bookable by both partners (the 4th bookable date differed
between partners because of each partner's own bookings, so the two were not racing for the same slot);
notifications.spec Reception lands on the Reception board (R24); qr-pass.spec exact reference text on the pass screen;
registration.spec Age field (`/^Age\*?$/`, not the consent text).

**Open — needs a decision:** `qr-pass.spec.ts:68` "Reception sees only Scan QR pass" expects Reception to land on
"Scan QR pass" with exactly one menu link (Phase 8, Q4). Since Phase 10 (R24) Reception lands on the Reception board.
Changing this test changes an asserted permission/menu rule, so it is not changed.

## 4. Local results after the corrections (Chromium, fresh database per run)

| Project | Passed | Failed | Not run | Failures |
|---|---|---|---|---|
| chromium-1366x768 | 27 | 2 | 6 | D-12 `/profile` H1 · qr-pass Reception rule (open) |
| chromium-1440x900 | 27 | 2 | 6 | same |
| chromium-834x1112 | 27 | 2 | 6 | same |
| chromium-390x844 | 27 | 2 | 6 | same |

Not run: 4 tests after a failure in a serial file (a11y Admin / Reception-and-leader / keyboard; qr-pass phone link) and
2 Reception tests that skip by design after the last bookable slot of the day (IST).
