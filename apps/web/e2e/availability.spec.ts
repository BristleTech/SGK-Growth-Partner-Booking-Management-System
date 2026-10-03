import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { authenticator } from 'otplib';

/** Phase 4: Admin blocks a cell in the cabin calendar → the partner availability API shows it Unavailable → unblock. */
const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';
const SECRET_FILE = '/tmp/e2e-admin-totp-secret.txt';
const PARTNER_MOBILE = process.env.E2E_PARTNER_MOBILE ?? '9000000001';

function nextWorkingDay(daysAhead: number): string {
  const d = new Date(Date.now() + 330 * 60_000);
  d.setUTCDate(d.getUTCDate() + daysAhead);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

test('Admin blocks and unblocks a cabin slot; partners see it as Unavailable meanwhile', async ({ page, browser }) => {
  const date = nextWorkingDay(7);
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  // This file runs before login.spec.ts (alphabetical order), so enrol the authenticator here if needed.
  await page.waitForTimeout(500);
  const setup = page.locator('.secret');
  if (await setup.count()) writeFileSync(SECRET_FILE, ((await setup.textContent()) ?? '').trim());
  await page.getByLabel('Digit 1').fill(authenticator.generate(readFileSync(SECRET_FILE, 'utf8').trim()));
  await page.getByRole('button', { name: /log in/i }).click();
  await page.goto('/admin/calendar');
  await page.getByLabel('Go to date').fill(date);
  await page.getByRole('button', { name: /^Lotus 11:00 AM: available/ }).click();
  await page.getByLabel('Other').check();
  await page.getByLabel(/Explain the reason/).fill('E2E check');
  await page.getByRole('button', { name: 'Block slot' }).click();
  await expect(page.getByRole('button', { name: /^Lotus 11:00 AM: blocked, Other/ })).toBeVisible();

  const partner = await (await browser.newContext()).newPage();
  await partner.goto('/login');
  await partner.getByLabel('Mobile number').fill(PARTNER_MOBILE);
  await partner.getByRole('button', { name: 'Send OTP' }).click();
  await expect(partner.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  let code: string | undefined;
  await expect.poll(() => (code = readFileSync(OUTBOX, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${PARTNER_MOBILE} `))?.split(' ')[1])).toBeTruthy();
  await partner.getByLabel('Digit 1').fill(code!);
  await partner.getByRole('button', { name: 'Log in' }).click();
  await expect(partner.getByRole('heading', { name: /active|Signed in/i })).toBeVisible();
  const before = await (await partner.request.get(`/api/v1/availability/${date}/CAB-LOTUS`)).json();
  expect(before.cabin.slots.find((s: { code: string }) => s.code === 'SGK-02').state).toBe('UNAVAILABLE');

  await page.getByRole('button', { name: /^Lotus 11:00 AM: blocked/ }).click();
  await page.getByRole('button', { name: 'Unblock' }).click();
  await expect(page.getByRole('button', { name: /^Lotus 11:00 AM: available/ })).toBeVisible();
  const after = await (await partner.request.get(`/api/v1/availability/${date}/CAB-LOTUS`)).json();
  expect(after.cabin.slots.find((s: { code: string }) => s.code === 'SGK-02').state).toBe('AVAILABLE');
});
