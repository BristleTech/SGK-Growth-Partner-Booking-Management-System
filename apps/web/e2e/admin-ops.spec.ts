import { Browser, Page, expect, test } from '@playwright/test';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

/** Phase 7 journeys (GitHub CI): Admin manual booking → confirm → cancel; partner reschedule of a confirmed booking. */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const PARTNER_C = process.env.E2E_PARTNER_C_MOBILE ?? '9000000003';
const PARTNER_B = process.env.E2E_PARTNER_B_MOBILE ?? '9000000002';

async function adminLogin(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, ADMIN_SECRET);
  await expect(page.getByRole('heading', { name: /Signed in as|^Good (morning|afternoon|evening),/ })).toBeVisible(); // Phase 11: Admin lands on the Dashboard
  return page;
}

async function partnerLogin(browser: Browser, mobile: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  const code = await newOtpAfter(page, mobile, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  return page;
}

test.describe.configure({ mode: 'serial' });

test('Admin creates a manual booking for an active partner, confirms it, then cancels it with a reason', async ({ browser }) => {
  const admin = await adminLogin(browser);
  await admin.goto('/admin/bookings/new');
  await admin.getByLabel('Search by name, mobile or GP ID').fill('E2E Partner C');
  await admin.locator('.partner-pick').first().click();
  await admin.locator('.chips button.chip:not([disabled])').nth(6).click(); // a date a week or so ahead
  await admin.locator('.chips').nth(1).locator('button.chip:not([disabled])').first().click(); // cabin
  await admin.locator('.chips').nth(2).locator('button.chip:not([disabled])').first().click(); // slot
  await admin.getByLabel('Guest name').fill('E2E Manual Guest');
  await admin.getByLabel('Guest mobile').fill(`98${String(Date.now()).slice(-8)}`);
  await admin.getByRole('button', { name: 'Land deal' }).click();
  await admin.getByLabel('Purpose and agenda of the meeting').fill('Discuss joint development of a 2-acre plot near the ring road and next steps.');
  await admin.getByRole('button', { name: 'No specific person' }).click();
  await admin.getByRole('button', { name: 'Review booking' }).click();
  await admin.getByRole('button', { name: 'Create booking request' }).click();
  await expect(admin.getByText('Booked by SGK admin')).toBeVisible();
  await admin.getByRole('button', { name: 'Approve & confirm' }).click();
  await admin.getByLabel('I have verified these details').check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Approve & confirm' }).click();
  await expect(admin.getByText('Booking confirmed.')).toBeVisible();
  await admin.getByRole('button', { name: 'Cancel booking' }).click();
  await admin.getByLabel('Office closure').check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(admin.getByText(/Cancelled by SGK/)).toBeVisible();
  // D-11: History attributes the cancellation to SGK (not the partner) and shows plain-English labels, not action codes
  const history = admin.locator('section', { has: admin.getByRole('heading', { name: 'History' }) });
  await expect(history).toContainText('Manual booking created');
  await expect(history).toContainText('QR pass issued');
  await expect(history).toContainText('Cancelled');
  await expect(history).not.toContainText('Cancelled by the partner');
  await expect(history).not.toContainText(/BOOKING_CREATED_MANUAL|QR_PASS_ISSUED|QR_PASS_REVOKED/);
});

test('a partner reschedules a confirmed booking; the original stays reserved until SGK confirms', async ({ browser }) => {
  const partner = await partnerLogin(browser, PARTNER_B);
  const csrf = (await partner.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';
  const months = [0, 1].map((k) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + k, 1); return d.toISOString().slice(0, 7); });
  const days: string[] = [];
  for (const m of months) for (const d of await (await partner.request.get(`/api/v1/availability/calendar?month=${m}`)).json()) if (d.state === 'AVAILABLE') days.push(d.date);
  const hold = await (await partner.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': csrf }, data: { date: days[3], cabinCode: 'CAB-AAKASH', slotCode: 'SGK-06' } })).json();
  const b = await (await partner.request.post('/api/v1/bookings', { headers: { 'X-CSRF-Token': csrf }, data: {
    holdId: hold.holdId, guests: [{ name: 'E2E Guest', mobile: `97${String(Date.now()).slice(-8)}` }], purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [] } })).json();
  const admin = await adminLogin(browser);
  expect(b.referenceId, 'the reschedule request was created').toMatch(/^SGK-GP-\d{4}-\d{6}$/);
  await admin.goto('/admin/bookings');
  await admin.getByLabel('Search bookings').fill(b.referenceId);
  // open the row whose reference cell is exactly this booking (not the first Review link of a possibly unfiltered list)
  const row = admin.locator('tbody tr').filter({ has: admin.getByRole('cell', { name: b.referenceId, exact: true }) });
  await expect(row).toHaveCount(1);
  await row.getByRole('link', { name: 'Review' }).click();
  await expect(admin).toHaveURL(/\/admin\/bookings\/[0-9a-f-]+$/);
  await expect(admin.locator('.ref').first()).toHaveText(b.referenceId);
  await admin.getByRole('button', { name: 'Approve & confirm' }).click();
  await admin.getByLabel('I have verified these details').check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Approve & confirm' }).click();
  await expect(admin.getByText('Booking confirmed.')).toBeVisible();

  await partner.goto(`/bookings/${b.referenceId}`);
  await partner.getByRole('link', { name: 'Reschedule' }).click();
  await expect(partner.getByText(`Rescheduling ${b.referenceId}.`)).toBeVisible();
  await partner.locator('.day.ok').nth(6).click();
  await partner.getByRole('button', { name: /^Select / }).first().click();
  await partner.locator('.slotbtn:not([disabled])').first().click();
  await partner.getByRole('button', { name: 'Review reschedule' }).click();
  await partner.getByRole('button', { name: 'Submit reschedule request' }).click();
  await expect(partner.getByRole('heading', { name: 'Reschedule requested' })).toBeVisible();
  await partner.goto(`/bookings/${b.referenceId}`);
  await expect(partner.getByText(/Reschedule requested →/)).toBeVisible();
});
