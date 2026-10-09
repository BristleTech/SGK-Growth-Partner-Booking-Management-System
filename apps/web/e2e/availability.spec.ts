import { expect, test } from '@playwright/test';
import { authenticator } from 'otplib';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

/** Phase 4: Admin blocks a cell in the cabin calendar → the partner availability API shows it Unavailable → unblock. */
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
  await staffSecondFactor(page, SECRET_FILE);
  // The second-factor step ends on /account, which then redirects the Admin to /admin (Phase 11). Wait for that landing
  // before navigating, or the app's own redirect interrupts the goto (WebKit: "interrupted by another navigation").
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening),/ })).toBeVisible();
  // The calendar loads its day on the client: wait for that first load (the page is hydrated and the date field is live),
  // then for the chosen date's data — a date typed before hydration is reset to today and never loaded.
  await page.waitForLoadState('networkidle'); // the dashboard's own /admin/calendar request (today) has completed
  const firstDay = page.waitForResponse((r) => r.url().includes('/api/v1/admin/calendar?date=') && r.ok());
  await page.goto('/admin/calendar');
  await firstDay;
  const chosenDay = page.waitForResponse((r) => r.url().includes(`/api/v1/admin/calendar?date=${date}`) && r.ok());
  await page.getByLabel('Go to date').fill(date);
  await chosenDay;
  await page.getByRole('button', { name: /^LOTUS 11:00 AM: available/ }).click();
  await page.getByLabel('Other').check();
  await page.getByLabel(/Explain the reason/).fill('E2E check');
  await page.getByRole('button', { name: 'Block slot' }).click();
  await expect(page.getByRole('button', { name: /^LOTUS 11:00 AM: blocked, Other/ })).toBeVisible();

  const partner = await (await browser.newContext()).newPage();
  await partner.goto('/login');
  await partner.getByLabel('Mobile number').fill(PARTNER_MOBILE);
  const code = await newOtpAfter(partner, PARTNER_MOBILE, () => partner.getByRole('button', { name: 'Send OTP' }).click());
  await expect(partner.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  await enterCode(partner, code);
  await partner.getByRole('button', { name: 'Log in' }).click();
  await expect(partner.getByRole('heading', { name: /active|Signed in/i })).toBeVisible();
  const before = await (await partner.request.get(`/api/v1/availability/${date}/CAB-LOTUS`)).json();
  expect(before.cabin.slots.find((s: { code: string }) => s.code === 'SGK-02').state).toBe('UNAVAILABLE');

  await page.getByRole('button', { name: /^LOTUS 11:00 AM: blocked/ }).click();
  await page.getByRole('button', { name: 'Unblock' }).click();
  await expect(page.getByRole('button', { name: /^LOTUS 11:00 AM: available/ })).toBeVisible();
  const after = await (await partner.request.get(`/api/v1/availability/${date}/CAB-LOTUS`)).json();
  expect(after.cabin.slots.find((s: { code: string }) => s.code === 'SGK-02').state).toBe('AVAILABLE');
});
