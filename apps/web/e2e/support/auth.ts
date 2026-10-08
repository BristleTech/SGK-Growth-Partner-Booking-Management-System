import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Page, expect } from '@playwright/test';
import { authenticator } from 'otplib';

/**
 * Phase 12 — shared sign-in steps for the browser tests. Test infrastructure only: the approved OTP, authenticator,
 * session and lockout rules are exercised unchanged; nothing here bypasses them.
 */
export const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';

/**
 * Types a 6-digit code into the six single-digit boxes the way a person does: focus "Digit 1", then press the digits
 * one by one and let the component move to the next box. (Filling the whole code into "Digit 1" does not work: each
 * box accepts one character, so the browser keeps only the first digit.) Then checks that every box holds its digit.
 */
export async function enterCode(page: Page, code: string): Promise<void> {
  expect(code, 'a 6-digit code').toMatch(/^\d{6}$/);
  const first = page.getByLabel('Digit 1');
  await first.click();
  await first.pressSequentially(code);
  for (let i = 0; i < 6; i++) await expect(page.getByLabel(`Digit ${i + 1}`), `digit ${i + 1} of the code`).toHaveValue(code[i]);
}

/** Every code written to the OTP test outbox for this mobile, oldest first. */
export function outboxCodes(mobile: string): string[] {
  if (!existsSync(OUTBOX)) return [];
  return readFileSync(OUTBOX, 'utf8').split('\n').filter((l) => l.startsWith(`+91${mobile} `)).map((l) => l.split(' ')[1]);
}

/**
 * Runs `send` (the click or key press that asks for an OTP) and returns the code created BY THAT REQUEST. The number of
 * outbox entries for the mobile is recorded first and only an entry added afterwards is accepted, so an older, already
 * used code is never returned.
 *
 * The suite signs the same three test partners in many times, so a request can fall inside the approved 60-second wait
 * before a new code ("Please wait before requesting another code."). The rule stays in force: like a real user, the
 * helper waits and asks again (a refused request creates no code and counts towards no limit), for at most 75 seconds.
 */
export async function newOtpAfter(page: Page, mobile: string, send: () => Promise<unknown>): Promise<string> {
  const before = outboxCodes(mobile).length;
  const refused = page.getByText('Please wait before requesting another code.');
  const deadline = Date.now() + 75_000;
  for (;;) {
    const sentAt = Date.now();
    await send();
    let state: 'new' | 'refused' | undefined;
    while (!state && Date.now() - sentAt < 10_000) {
      if (outboxCodes(mobile).length > before) state = 'new';
      else if (Date.now() - sentAt > 1_000 && (await refused.isVisible())) state = 'refused';
      else await page.waitForTimeout(200);
    }
    if (state === 'new') {
      const all = outboxCodes(mobile);
      return all[all.length - 1];
    }
    if (state !== 'refused' || Date.now() > deadline) throw new Error(`No new OTP for ${mobile} appeared in the test outbox (${state ?? 'no answer'})`);
    await page.waitForTimeout(5_000);
  }
}

/** Partner OTP sign-in from an open page: asks for a code, enters only the new code, and logs in. */
export async function partnerOtpLogin(page: Page, mobile: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  const code = await newOtpAfter(page, mobile, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/**
 * The authenticator step after a staff password (Admin, MD, CEO, BDM). Waits for the second-factor page. On first-time
 * setup (?setup=1) it waits until the setup key is shown and saves THAT key — the server issues a new key on every
 * setup visit, so a key saved earlier is never used there. Otherwise it uses the saved, already-confirmed key.
 * `secret` is either a file path or an in-memory holder.
 */
export async function staffSecondFactor(page: Page, secret: string | { secret: string }): Promise<void> {
  await page.waitForURL(/\/staff\/second-factor/);
  if (new URL(page.url()).searchParams.get('setup') === '1') {
    const key = page.locator('.secret');
    await expect(key, 'the authenticator setup key').toBeVisible();
    await expect(key).toHaveText(/\S/);
    const shown = ((await key.textContent()) ?? '').trim();
    if (typeof secret === 'string') writeFileSync(secret, shown);
    else secret.secret = shown;
  }
  const current = typeof secret === 'string' ? readFileSync(secret, 'utf8').trim() : secret.secret;
  await enterCode(page, authenticator.generate(current));
  await page.getByRole('button', { name: /log in/i }).click();
  // The step is complete only when the app has accepted the code and left the second-factor page (session cookies set).
  await page.waitForURL((u) => !u.pathname.startsWith('/staff/second-factor'));
}
