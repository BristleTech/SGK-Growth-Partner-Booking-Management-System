import { expect, test } from '@playwright/test';
import { staffSecondFactor } from './support/auth';

/**
 * Narrow screens: the Admin menu is one row that scrolls sideways. It shows the current page's link, and it must not
 * snap back after the person has scrolled it (fonts finish loading later in some browsers, e.g. Firefox).
 */
test('Admin menu on narrow screens: reveals the current page, then keeps the person\'s own scrolling', async ({ page }) => {
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, '/tmp/e2e-admin-totp-secret.txt');
  await expect(page).toHaveURL(/\/admin$/);
  const nav = page.locator('.admin-bar nav');
  test.skip(await nav.evaluate((n) => n.scrollWidth <= n.clientWidth), 'the menu does not scroll at this width');

  // The person scrolls the menu to a link at the far end; a late font load must not move it back.
  await page.getByRole('link', { name: 'System health' }).scrollIntoViewIfNeeded();
  const scrolled = await nav.evaluate((n) => n.scrollLeft);
  expect(scrolled).toBeGreaterThan(0);
  await page.evaluate(() => document.fonts.dispatchEvent(new Event('loadingdone')));
  expect(await nav.evaluate((n) => n.scrollLeft)).toBe(scrolled);

  // Opening a page far along the menu still brings its link into view.
  await page.getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await expect(page.locator('.admin-bar nav a.on')).toHaveText('Reports');
  await expect(page.locator('.admin-bar nav a.on')).toBeInViewport();
});
