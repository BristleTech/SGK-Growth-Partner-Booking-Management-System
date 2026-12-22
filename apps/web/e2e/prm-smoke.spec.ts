import { Browser, Page, expect, test } from '@playwright/test';
import { enterCode, requestPartnerOtp, staffSecondFactor } from './support/auth';

/**
 * GP PRM (Layer 2) sits inside the cabin-booking app: the same partner sign-in and the same Admin sign-in reach both.
 * Smoke test: every PRM screen opens without an error from either shell, and the booking menus still work beside it.
 */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const PARTNER = process.env.E2E_PARTNER_E_MOBILE ?? '9000000005';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('response', (r) => { if (r.url().includes('/api/v1/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
  return errors;
}

async function partnerLogin(browser: Browser, mobile: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  const code = await requestPartnerOtp(page, mobile);
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  return page;
}

async function adminLogin(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, ADMIN_SECRET);
  await expect(page.getByRole('heading', { name: /Signed in as|^Good (morning|afternoon|evening),/ })).toBeVisible();
  return page;
}

test('a partner moves between cabin booking and Projects with one sign-in; every partner PRM screen opens', async ({ browser }) => {
  const p = await partnerLogin(browser, PARTNER);
  const errors = watchErrors(p);
  await p.goto('/dashboard');
  await p.locator('.gp-bar').getByRole('link', { name: 'Projects' }).click();
  await expect(p).toHaveURL(/\/projects$/);
  for (const u of ['/projects', '/projects/new', '/projects/mine', '/projects/invest', '/projects/payments']) {
    await p.goto(u);
    await expect(p.locator('h1').first()).toBeVisible();
    await expect(p.getByRole('alert').filter({ hasText: /something went wrong|error/i })).toHaveCount(0);
  }
  // Back to cabin booking from Projects, still signed in.
  await p.locator('.gp-bar').getByRole('link', { name: 'My bookings' }).click();
  await expect(p).toHaveURL(/\/bookings$/);
  await p.goto('/book');
  await expect(p.locator('h1').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('Admin opens Projects (PRM) beside the booking menus; every staff PRM screen opens', async ({ browser }) => {
  const a = await adminLogin(browser);
  const errors = watchErrors(a);
  await a.locator('.admin-bar nav').getByRole('link', { name: 'Projects (PRM)' }).click();
  await expect(a).toHaveURL(/\/admin\/prm$/);
  for (const u of ['/admin/prm', '/admin/prm/deals', '/admin/prm/investments', '/admin/prm/reports', '/admin/prm/settings']) {
    await a.goto(u);
    await expect(a.locator('h1').first()).toBeVisible();
  }
  await a.locator('.admin-bar nav').getByRole('link', { name: 'Booking requests' }).click();
  await expect(a.locator('h1').first()).toBeVisible();
  expect(errors).toEqual([]);
});
