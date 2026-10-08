import { expect, test } from '@playwright/test';
import { enterCode, newOtpAfter } from './support/auth';

/**
 * Phase 12 — D-08: the 15-minute access token must be renewed silently while the session (30 days for partners,
 * 12 hours for staff) is still valid. Removing the access cookie reproduces what the browser does when it expires.
 */

test('after the access token expires, pages and actions keep working without signing in again', async ({ page, context }) => {
  const mobile = process.env.E2E_PARTNER_B_MOBILE ?? '9000000002';
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  const code = await newOtpAfter(page, mobile, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();

  const cookies = await context.cookies();
  await context.clearCookies({ name: 'sgk_at' });                              // the 15-minute access cookie expires
  expect((await context.cookies()).some((c) => c.name === 'sgk_at')).toBe(false);
  await page.goto('/bookings');                                                // page load: "who is signed in" + list
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('Please log in.')).toHaveCount(0);
  expect((await context.cookies()).some((c) => c.name === 'sgk_at'), 'a new access token was issued').toBe(true);
  expect((await context.cookies()).find((c) => c.name === 'sgk_rt')?.value).not.toBe(cookies.find((c) => c.name === 'sgk_rt')?.value);

  await context.clearCookies();                                                // the session has really ended
  await page.goto('/bookings');
  await expect(page).toHaveURL(/\/login/);
});
