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

## 2. Application defects found — logged, NOT fixed (founder decision)

| ID | Severity | Defect |
|---|---|---|
| D-09 | S2 (suspected — confirm on real phones) | Pasting the whole OTP / authenticator code, or SMS one-time-code autofill, may keep only the first digit: each code box has `maxLength={1}`, which browsers also apply to pasted text, so the component's "paste the whole code" path cannot be reached. `apps/web/components/OtpInput.tsx`. |
| D-10 | S2 accessibility | `/book` date calendar: `role="grid"` contains buttons directly (no row / gridcell) — axe `aria-required-children`, impact **critical**, all four viewports. |
| D-11 | S3 | Admin booking History says "Cancelled by the partner" for a cancellation made by SGK Admin (both record `BOOKING_CANCELLED`; label in `apps/web/lib/workflow.ts`). The same History shows raw codes (`BOOKING_CREATED_MANUAL`, `QR_PASS_ISSUED`, `QR_PASS_REVOKED`) instead of labels. |

## 3. Test-side defects found after sign-in started working — NOT changed (need approval: they edit assertions/locators)

These tests were written against earlier screens and never ran. Each stops its serial file.

| Spec | Problem |
|---|---|
| login.spec.ts:11 | Expects heading "Signed in as" for a partner; the approved partner landing is "Your account is active". |
| availability.spec.ts:16 | Looks for cell `Lotus 11:00 AM: available`; cabin names are seeded as `LOTUS` (times out at 90 s). |
| booking.spec.ts:38 | Slot locator `/11:00 AM/` now matches two slots (labels are ranges: 10:00 AM–11:00 AM, 11:00 AM–12:00 PM). |
| notifications.spec.ts:86 | Expects Reception to land on "Scan QR pass"; Reception lands on the Reception board (R24, Phase 10). |
| qr-pass.spec.ts:33 | `getByText(ref)` matches both the back link and the reference on the pass screen (needs an exact match). |
| registration.spec.ts:12 | `getByLabel('Age')` also matches the consent checkbox ("man**age** my bookings"). |
