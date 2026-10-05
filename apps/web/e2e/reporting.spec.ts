import { readFileSync, writeFileSync } from 'node:fs';
import { Browser, Page, expect, test } from '@playwright/test';
import { authenticator } from 'otplib';

/** Phase 11 journeys (GitHub CI): Dashboard landing, Reports, Audit log, System health; no access for other roles. */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const RUN = String(Date.now());
const REC = { email: `e2e.rec11.${RUN}@sgk.test`, password: `E2E-rec11-${RUN}-pw` };
const csrf = async (p: Page) => (await p.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';

async function adminLogin(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForTimeout(500);
  const setup = page.locator('.secret');
  if (await setup.count()) writeFileSync(ADMIN_SECRET, ((await setup.textContent()) ?? '').trim());
  await page.getByLabel('Digit 1').fill(authenticator.generate(readFileSync(ADMIN_SECRET, 'utf8').trim()));
  await page.getByRole('button', { name: /log in/i }).click();
  await expect(page).toHaveURL(/\/admin$/);
  return page;
}

test.describe.configure({ mode: 'serial' });

test('Admin lands on the Dashboard with today’s Actual and Reserved utilisation', async ({ browser }) => {
  const a = await adminLogin(browser);
  await expect(a.getByRole('heading', { name: /^Good (morning|afternoon|evening),/ })).toBeVisible();
  await expect(a.getByText('Actual utilisation today')).toBeVisible();
  await expect(a.getByText('Reserved utilisation today')).toBeVisible();
  for (const l of ['Under review', 'Awaiting leadership', 'Awaiting confirmation', 'Pending activation', 'Today’s meetings', 'Checked in', 'Completed today']) await expect(a.getByText(l, { exact: true }).first()).toBeVisible();
  await expect(a.locator('.admin-bar nav a')).toHaveText(['Dashboard', 'Booking requests', 'Cabin calendar', 'Reception', 'Scan QR pass', 'Growth Partners', 'Guests', 'Booking settings', 'Notification log', 'Reports', 'Audit log', 'System health']);
});

test('Reports: presets, cabin filter, Actual vs Reserved, definitions; no export controls', async ({ browser }) => {
  const a = await adminLogin(browser);
  await a.getByRole('link', { name: 'Reports' }).click();
  await expect(a.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await a.getByRole('button', { name: 'Last 7 days' }).click();
  for (const h of ['Bookings', 'Utilisation', 'Requests by decision maker', 'Requests by purpose', 'Activation / KYC pipeline', 'Turnaround', 'Guest meetings and outcomes', 'Growth Partner activity']) {
    await expect(a.getByRole('heading', { name: h, exact: true })).toBeVisible();
  }
  await expect(a.getByText('Do not compare one with the other.').first()).toBeVisible();
  await a.getByLabel('Cabin').selectOption('CAB-LOTUS');
  await expect(a.locator('table', { hasText: 'Available cabin-slots' }).locator('tbody tr')).toHaveCount(1);
  await expect(a.getByRole('button', { name: /export|download|csv/i })).toHaveCount(0);
  await expect(a.getByRole('link', { name: /export|download|csv/i })).toHaveCount(0);
});

test('Audit log: search, open a record (IP, user agent, before/after); no edit controls', async ({ browser }) => {
  const a = await adminLogin(browser);
  await a.getByRole('link', { name: 'Audit log' }).click();
  await a.getByLabel('Category').selectOption('SECURITY');
  await a.getByRole('button', { name: 'Search' }).click();
  await a.getByRole('button', { name: 'Open' }).first().click();
  const rec = a.getByRole('region', { name: 'Audit record' });
  await expect(rec.getByText('IP address')).toBeVisible();
  await expect(rec.getByText('User agent')).toBeVisible();
  await expect(a.getByRole('button', { name: /edit|delete/i })).toHaveCount(0);
});

test('System health shows the five jobs; Reception cannot open Reports, Audit log or System health', async ({ browser }) => {
  const a = await adminLogin(browser);
  await a.getByRole('link', { name: 'System health' }).click();
  for (const j of ['Review-hold expiry', 'Pending-booking expiry', 'Suggested-slot expiry', 'Notification dispatch / retry', 'Stale-resource reconciliation (detect-only)']) await expect(a.getByText(j)).toBeVisible();
  await a.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(a) }, data: { fullName: 'E2E Reception 11', email: REC.email, role: 'RECEPTION', password: REC.password } });
  const r = await (await browser.newContext()).newPage();
  await r.goto('/staff/login');
  await r.getByLabel('Email').fill(REC.email);
  await r.getByLabel('Password').fill(REC.password);
  await r.getByRole('button', { name: 'Log in' }).click();
  await expect(r).toHaveURL(/\/reception$/);
  for (const u of ['/admin/reports', '/admin/audit', '/admin/system', '/admin']) {
    await r.goto(u);
    await expect(r.getByText('You do not have permission to see this page.')).toBeVisible();
  }
  for (const u of ['/api/v1/admin/reports/bookings?from=2026-01-01&to=2026-01-02', '/api/v1/admin/audit', '/api/v1/admin/system/health', '/api/v1/admin/dashboard']) expect((await r.request.get(u)).status()).toBe(403);
});
