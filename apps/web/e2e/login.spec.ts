import { expect, test } from '@playwright/test';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

const PARTNER_MOBILE = process.env.E2E_PARTNER_MOBILE ?? '9000000001';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1';
export const SECRET_FILE = '/tmp/e2e-admin-totp-secret.txt';

test.describe.configure({ mode: 'serial' });

test('Growth Partner logs in with an OTP and logs out', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(PARTNER_MOBILE);
  const code = await newOtpAfter(page, PARTNER_MOBILE, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible(); // approved partner landing (V0.5)
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('Admin logs in with password and authenticator app, then logs out', async ({ page }) => {
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: /authenticator/ })).toBeVisible();
  await staffSecondFactor(page, SECRET_FILE);
  await expect(page).toHaveURL(/\/admin$/); // Phase 11: Admin lands on the Dashboard
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening),/ })).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/staff\/login$/);
});
