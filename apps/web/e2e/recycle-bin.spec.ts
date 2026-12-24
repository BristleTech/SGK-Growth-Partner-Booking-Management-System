import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { staffSecondFactor } from './support/auth';

/** Admin deletes a Growth Partner, finds them in the recycle bin and restores them. */
const RUN = String(Date.now());
const NAME = `E2E Bin ${RUN}`;

test('Admin deletes a Growth Partner, sees them in the recycle bin and restores them', async ({ page }) => {
  execFileSync('npm', ['run', 'create-test-partner', '--workspace', 'apps/api', '--', '--mobile', `97${RUN.slice(-8)}`, '--name', NAME, '--active'], { cwd: '../..' });
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, '/tmp/e2e-admin-totp-secret.txt');
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto('/admin/partners');
  await page.getByRole('tab', { name: /^Active/ }).click();
  await page.getByLabel('Search').fill(NAME);
  await page.getByRole('button', { name: `Delete ${NAME}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('You can restore it for 7 days');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: `Delete ${NAME}` }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status')).toContainText(`${NAME} moved to the recycle bin.`);
  await expect(page.getByText('No Growth Partners match.')).toBeVisible();

  await page.getByRole('link', { name: 'Open recycle bin' }).click();
  const row = page.locator('tr', { hasText: NAME });
  await expect(row).toContainText('7 days left');
  await row.getByRole('button', { name: `Restore ${NAME}` }).click();
  await expect(page.getByRole('status')).toContainText(`${NAME} is restored.`);
  await expect(row).toHaveCount(0);
});
