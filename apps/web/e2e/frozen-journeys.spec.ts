import { existsSync } from 'node:fs';
import { Browser, Page, expect, test } from '@playwright/test';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

/**
 * Phase 12 — frozen V0.5 journeys not yet covered in the browser (TS §42): MD approval and BDM approval.
 * (CEO approval, No specific person, alternative slot accept/decline are in leadership.spec.ts. Expire,
 * 10-minute alert and No-show depend on the clock and are proven by the API tests with a controlled clock.)
 */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const PARTNER = process.env.E2E_PARTNER_A_MOBILE ?? '9000000001';
const LEADERS = {
  MD: { email: 'e2e.md@sgk.test', password: 'E2E-md-password-123', secret: '/tmp/e2e-md-totp-secret.txt', title: 'Managing Director' },
  BDM: { email: 'e2e.bdm@sgk.test', password: 'E2E-bdm-password-12', secret: '/tmp/e2e-bdm-totp-secret.txt', title: 'Business Development Manager' },
} as const;
const csrf = async (p: Page) => (await p.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';

async function staffLogin(browser: Browser, email: string, password: string, secretFile: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, secretFile);
  await expect(page.getByRole('heading', { name: /Signed in as|^Good (morning|afternoon|evening),/ })).toBeVisible();
  return page;
}
async function partnerPage(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(PARTNER);
  const code = await newOtpAfter(page, PARTNER, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  return page;
}
let dayIndex = 20;
async function book(page: Page, dm: string, slotCode: string): Promise<string> {
  const months = [0, 1].map((k) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + k, 1); return d.toISOString().slice(0, 7); });
  const days: string[] = [];
  for (const m of months) for (const d of await (await page.request.get(`/api/v1/availability/calendar?month=${m}`)).json()) if (d.state === 'AVAILABLE') days.push(d.date);
  const date = days[dayIndex++ % days.length];
  const hold = await (await page.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': await csrf(page) }, data: { date, cabinCode: 'CAB-LOTUS', slotCode } })).json();
  const b = await (await page.request.post('/api/v1/bookings', { headers: { 'X-CSRF-Token': await csrf(page) }, data: {
    holdId: hold.holdId, guests: [{ name: 'E2E Guest', mobile: `96${String(Date.now()).slice(-8)}` }], purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: dm, specialRequirements: [] } })).json();
  return b.referenceId;
}

test.describe.configure({ mode: 'serial' });

test('setup: Admin creates the MD and BDM accounts', async ({ browser }) => {
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  for (const [role, l] of Object.entries(LEADERS)) {
    if (existsSync(l.secret)) continue;
    const r = await admin.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { fullName: `E2E ${role}`, email: l.email, role, password: l.password } });
    expect([201, 409]).toContain(r.status());
  }
});

for (const [role, slot, decision] of [['MD', 'SGK-06', 'Approve'], ['BDM', 'SGK-07', 'Approve']] as const) {
  test(`${role} request: Admin sends → ${role} ${decision.toLowerCase()}s → Admin confirms`, async ({ browser }) => {
    const l = LEADERS[role];
    const page = await partnerPage(browser);
    const ref = await book(page, role, slot);
    const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
    expect(ref, 'the booking request was created').toMatch(/^SGK-GP-\d{4}-\d{6}$/);
    await admin.goto('/admin/bookings');
    await admin.getByLabel('Search bookings').fill(ref);
    // The search runs asynchronously: open the row whose reference cell is exactly this booking (not the first link of a
    // list that may not be filtered yet), and check the opened booking is that request.
    const row = admin.locator('tbody tr').filter({ has: admin.getByRole('cell', { name: ref, exact: true }) });
    await expect(row).toHaveCount(1);
    await row.getByRole('link', { name: /Review|Confirm|View/ }).click();
    await expect(admin).toHaveURL(/\/admin\/bookings\/[0-9a-f-]+$/);
    await expect(admin.locator('.ref').first()).toHaveText(ref);
    await admin.getByRole('button', { name: `Send to the ${l.title}` }).click();
    await admin.getByRole('dialog').getByRole('button', { name: `Send to the ${l.title}` }).click();
    await expect(admin.getByText('With leadership')).toBeVisible();
    const leader = await staffLogin(browser, l.email, l.password, l.secret);
    await leader.goto('/leader');
    await leader.getByText(ref).click();
    await leader.getByRole('button', { name: decision }).click();
    await leader.getByRole('dialog').getByRole('button', { name: decision }).click();
    await expect(leader.getByText('Approved · being confirmed')).toBeVisible();
    await admin.reload();
    await admin.getByRole('button', { name: 'Confirm booking' }).click();
    await admin.getByLabel('I have verified these details').check();
    await admin.getByRole('dialog').getByRole('button', { name: 'Confirm booking' }).click();
    await expect(admin.getByText('Booking confirmed.')).toBeVisible();
    await page.goto(`/bookings/${ref}`);
    await expect(page.getByText('Confirmed', { exact: true })).toBeVisible();
  });
}
