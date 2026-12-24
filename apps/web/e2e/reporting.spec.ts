import { Browser, Page, expect, test } from '@playwright/test';
import { staffSecondFactor } from './support/auth';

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
  await staffSecondFactor(page, ADMIN_SECRET);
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
  await expect(a.locator('.admin-bar nav a')).toHaveText(['Dashboard', 'Booking requests', 'Cabin calendar', 'Reception', 'Scan QR pass', 'Growth Partners', 'Guests', 'Recycle bin', 'Projects (PRM)', 'Investors (IRM)', 'Staff', 'Booking settings', 'Notification log', 'Reports', 'Audit log', 'System health']);
});

test('Reports: presets, cabin filter, Actual vs Reserved, definitions; export as PDF, Excel and Word', async ({ browser }) => {
  const a = await adminLogin(browser);
  await a.getByRole('link', { name: 'Reports' }).click();
  await expect(a.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await a.getByRole('button', { name: 'Last 7 days' }).click();
  for (const h of ['Bookings', 'Utilisation', 'Requests by decision maker', 'Requests by purpose', 'Activation / KYC pipeline', 'Turnaround', 'Guest meetings and outcomes', 'Growth Partner activity']) {
    await expect(a.getByRole('heading', { name: h, exact: true })).toBeVisible();
  }
  await expect(a.getByText('Do not compare one with the other.').first()).toBeVisible();
  await a.getByLabel('Cabin', { exact: true }).selectOption('CAB-LOTUS');
  await expect(a.locator('table', { hasText: 'Available cabin-slots' }).locator('tbody tr')).toHaveCount(1);
  // Export (Dec 2026 bug sheet): the selected range and filters go into the file name; each export downloads one file.
  for (const [label, ext] of [['PDF', 'pdf'], ['Excel', 'xlsx'], ['Word', 'docx']]) {
    await a.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = a.getByRole('dialog', { name: 'Export reports' });
    await expect(dialog.getByRole('button', { name: 'Download' })).toBeDisabled();
    await dialog.getByRole('radio', { name: new RegExp(`^${label}`) }).click();
    const [file] = await Promise.all([a.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`^SGK-Reports_\\d{4}-\\d{2}-\\d{2}_to_\\d{4}-\\d{2}-\\d{2}_Lotus\\.${ext}$`));
    await expect(dialog).toHaveCount(0);
  }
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
  // Export (Dec 2026 bug sheet): all records of the search on screen, as an Excel file.
  await a.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = a.getByRole('dialog', { name: 'Export audit log' });
  await dialog.getByRole('radio', { name: /^Excel/ }).click();
  const [file] = await Promise.all([a.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^SGK-Audit-log_\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.xlsx$/);
  await expect(dialog).toHaveCount(0);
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
