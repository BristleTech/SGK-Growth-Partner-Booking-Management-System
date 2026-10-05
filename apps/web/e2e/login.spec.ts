import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { authenticator } from 'otplib';

const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';
const PARTNER_MOBILE = process.env.E2E_PARTNER_MOBILE ?? '9000000001';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1';
export const SECRET_FILE = '/tmp/e2e-admin-totp-secret.txt';

function latestCode(mobile: string): string | undefined {
  const lines = readFileSync(OUTBOX, 'utf8').trim().split('\n').reverse();
  return lines.find((l) => l.startsWith(`+91${mobile} `))?.split(' ')[1];
}

test.describe.configure({ mode: 'serial' });

test('Growth Partner logs in with an OTP and logs out', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(PARTNER_MOBILE);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  let code: string | undefined;
  await expect.poll(() => (code = latestCode(PARTNER_MOBILE))).toBeTruthy();
  await page.getByLabel('Digit 1').fill(code!);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: /Signed in as/ })).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('Admin logs in with password and authenticator app, then logs out', async ({ page }) => {
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: /authenticator/ })).toBeVisible();
  const setup = page.locator('.secret');
  await page.waitForTimeout(500);
  const secret = (await setup.count()) ? await setup.textContent() : existsSync(SECRET_FILE) ? readFileSync(SECRET_FILE, 'utf8') : undefined;
  if (secret) writeFileSync(SECRET_FILE, secret.trim());
  await page.getByLabel('Digit 1').fill(authenticator.generate(secret!.trim()));
  await page.getByRole('button', { name: /log in/i }).click();
  await expect(page).toHaveURL(/\/admin$/); // Phase 11: Admin lands on the Dashboard
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening),/ })).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/staff\/login$/);
});
