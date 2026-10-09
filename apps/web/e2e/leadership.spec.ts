import { existsSync } from 'node:fs';
import { Browser, BrowserContext, Page, expect, test } from '@playwright/test';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

/**
 * Phase 6 journeys (run on GitHub CI): CEO approve → Admin confirm; No specific person → Approve & confirm;
 * CEO suggests a slot → partner accepts; CEO suggests → partner declines.
 */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const CEO_SECRET = '/tmp/e2e-ceo-totp-secret.txt';
const CEO_EMAIL = 'e2e.ceo@sgk.test';
const CEO_PASSWORD = 'E2E-ceo-password-12';
const PARTNER = process.env.E2E_PARTNER_C_MOBILE ?? '9000000003';

async function staffLogin(browser: Browser, email: string, password: string, secretFile: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, secretFile);
  await expect(page.getByRole('heading', { name: /Signed in as|^Good (morning|afternoon|evening),/ })).toBeVisible(); // Phase 11: Admin lands on the Dashboard
  return page;
}

async function partnerContext(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(PARTNER);
  const code = await newOtpAfter(page, PARTNER, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  return { ctx, page };
}

let dayIndex = 10;
/** Book through the API as the logged-in partner on a fresh bookable date. */
async function book(page: Page, dm: string, slotCode = 'SGK-02'): Promise<string> {
  const months = [0, 1].map((k) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + k, 1); return d.toISOString().slice(0, 7); });
  const days: string[] = [];
  for (const m of months) for (const d of await (await page.request.get(`/api/v1/availability/calendar?month=${m}`)).json()) if (d.state === 'AVAILABLE') days.push(d.date);
  const date = days[dayIndex++ % days.length];
  const csrf = (await page.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';
  const hold = await (await page.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': csrf }, data: { date, cabinCode: 'CAB-VAJRA', slotCode } })).json();
  const b = await (await page.request.post('/api/v1/bookings', { headers: { 'X-CSRF-Token': csrf }, data: {
    holdId: hold.holdId, guests: [{ name: 'E2E Guest', mobile: `98${String(Date.now()).slice(-8)}` }], purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: dm, specialRequirements: [],
  } })).json();
  return b.referenceId;
}

async function openRequestAsAdmin(admin: Page, ref: string) {
  expect(ref, 'the booking request was created').toMatch(/^SGK-GP-\d{4}-\d{6}$/);
  await admin.goto('/admin/bookings');
  await admin.getByLabel('Search bookings').fill(ref);
  // The search runs asynchronously: wait for the row whose reference cell is exactly this booking, then open it from
  // that row (never the first link of a list that may not be filtered yet).
  const row = admin.locator('tbody tr').filter({ has: admin.getByRole('cell', { name: ref, exact: true }) });
  await expect(row).toHaveCount(1);
  await row.getByRole('link', { name: /Review|Confirm|View/ }).click();
  await expect(admin).toHaveURL(/\/admin\/bookings\/[0-9a-f-]+$/);
  await expect(admin.locator('.ref').first()).toHaveText(ref); // the booking opened is the intended request
}

test.describe.configure({ mode: 'serial' });

test('setup: Admin creates the CEO account', async ({ browser }) => {
  if (existsSync(CEO_SECRET)) return;
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  const csrf = (await admin.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';
  const r = await admin.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': csrf }, data: { fullName: 'E2E CEO', email: CEO_EMAIL, role: 'CEO', password: CEO_PASSWORD } });
  expect([201, 409]).toContain(r.status());
});

test('CEO request: Admin sends → CEO approves → Admin confirms with the 8 checks', async ({ browser }) => {
  const { page } = await partnerContext(browser);
  const ref = await book(page, 'CEO');
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  await openRequestAsAdmin(admin, ref);
  await admin.getByRole('button', { name: 'Send to the Chief Executive Officer' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Send to the Chief Executive Officer' }).click();
  await expect(admin.getByText('With leadership')).toBeVisible();
  const ceo = await staffLogin(browser, CEO_EMAIL, CEO_PASSWORD, CEO_SECRET);
  await ceo.getByRole('link', { name: 'Meeting requests' }).click();
  await ceo.getByText(ref).click();
  await ceo.getByRole('button', { name: 'Approve' }).click();
  await ceo.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(ceo.getByText('Approved · being confirmed')).toBeVisible();
  await admin.reload();
  await admin.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(admin.getByText('Final availability')).toBeVisible();
  await admin.getByLabel('I have verified these details').check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Confirm booking' }).click();
  await expect(admin.getByText('Booking confirmed.')).toBeVisible();
  await page.goto(`/bookings/${ref}`);
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible();
});

test('No specific person: Admin approves & confirms directly', async ({ browser }) => {
  const { page } = await partnerContext(browser);
  const ref = await book(page, 'NONE', 'SGK-03');
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  await openRequestAsAdmin(admin, ref);
  await admin.getByRole('button', { name: 'Approve & confirm' }).click();
  await admin.getByLabel('I have verified these details').check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Approve & confirm' }).click();
  await expect(admin.getByText('Booking confirmed.')).toBeVisible();
});

for (const answer of ['Accept new slot', 'Decline'] as const) {
  test(`CEO suggests another slot → partner chooses "${answer}"`, async ({ browser }) => {
    const { page } = await partnerContext(browser);
    const ref = await book(page, 'CEO', answer === 'Decline' ? 'SGK-05' : 'SGK-04');
    const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
    await openRequestAsAdmin(admin, ref);
    await admin.getByRole('button', { name: 'Send to the Chief Executive Officer' }).click();
    await admin.getByRole('dialog').getByRole('button', { name: 'Send to the Chief Executive Officer' }).click();
    const ceo = await staffLogin(browser, CEO_EMAIL, CEO_PASSWORD, CEO_SECRET);
    await ceo.goto('/leader');
    await ceo.getByText(ref).click();
    await ceo.getByRole('button', { name: 'Suggest another slot' }).click();
    await ceo.locator('.opt-grid .choice').first().click();
    await ceo.getByLabel('Note to the partner (optional)').fill('This time suits me better');
    await ceo.getByRole('button', { name: 'Suggest this slot' }).click();
    await expect(ceo.getByText('New slot suggested')).toBeVisible();
    await page.goto(`/bookings/${ref}`);
    await expect(page.getByText('This time suits me better')).toBeVisible();
    await page.getByRole('button', { name: answer }).click();
    await expect(page.getByText(answer === 'Decline' ? 'Declined' : 'Approved · being confirmed', { exact: true })).toBeVisible();
  });
}
