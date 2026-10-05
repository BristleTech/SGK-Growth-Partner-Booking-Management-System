import { readFileSync, writeFileSync } from 'node:fs';
import { Browser, Page, expect, test } from '@playwright/test';
import { authenticator } from 'otplib';

/** Phase 9 journeys (GitHub CI). Staff passwords are generated per run; no real credentials. */
const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const PARTNER = process.env.E2E_PARTNER_B_MOBILE ?? '9000000002';
const RUN = String(Date.now());
const CEO = { email: `e2e.ceo.${RUN}@sgk.test`, password: `E2E-ceo-${RUN}-pw`, secret: '' };
const REC = { email: `e2e.rec9.${RUN}@sgk.test`, password: `E2E-rec-${RUN}-pw` };
const csrf = async (p: Page) => (await p.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';

async function staffLogin(browser: Browser, email: string, password: string, secretFile?: string, secretHolder?: { secret: string }): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForTimeout(500);
  if (secretFile || secretHolder) {
    const setup = page.locator('.secret');
    if (await setup.count()) {
      const sec = ((await setup.textContent()) ?? '').trim();
      if (secretFile) writeFileSync(secretFile, sec);
      if (secretHolder) secretHolder.secret = sec;
    }
    const sec = secretFile ? readFileSync(secretFile, 'utf8').trim() : secretHolder!.secret;
    await page.getByLabel('Digit 1').fill(authenticator.generate(sec));
    await page.getByRole('button', { name: /log in/i }).click();
  }
  return page;
}

test.describe.configure({ mode: 'serial' });
let ref = '';
let bookingId = '';

test('a partner request appears in the Admin bell and opens the Admin booking; the CEO sees only their own request', async ({ browser }) => {
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  await expect(admin.getByRole('heading', { name: /Signed in as|^Good (morning|afternoon|evening),/ })).toBeVisible(); // Phase 11: Admin lands on the Dashboard
  for (const [u, role] of [[CEO, 'CEO'], [REC, 'RECEPTION']] as const) {
    await admin.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { fullName: `E2E ${role}`, email: u.email, role, password: u.password } });
  }
  const partner = await (await browser.newContext()).newPage();
  await partner.goto('/login');
  await partner.getByLabel('Mobile number').fill(PARTNER);
  await partner.getByRole('button', { name: 'Send OTP' }).click();
  let code: string | undefined;
  await expect.poll(() => (code = readFileSync(OUTBOX, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${PARTNER} `))?.split(' ')[1])).toBeTruthy();
  await partner.getByLabel('Digit 1').fill(code!);
  await partner.getByRole('button', { name: 'Log in' }).click();
  await expect(partner.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  const months = [0, 1].map((k) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + k, 1); return d.toISOString().slice(0, 7); });
  const days: string[] = [];
  for (const m of months) for (const d of await (await partner.request.get(`/api/v1/availability/calendar?month=${m}`)).json()) if (d.state === 'AVAILABLE') days.push(d.date);
  const hold = await (await partner.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': await csrf(partner) }, data: { date: days[12], cabinCode: 'CAB-SURYA', slotCode: 'SGK-06' } })).json();
  const b = await (await partner.request.post('/api/v1/bookings', { headers: { 'X-CSRF-Token': await csrf(partner) }, data: {
    holdId: hold.holdId, guests: [{ name: 'E2E N Guest', mobile: `95${RUN.slice(-8)}` }], purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'CEO', specialRequirements: [] } })).json();
  ref = b.referenceId;

  await admin.goto('/admin/bookings');
  await admin.getByRole('button', { name: /Notifications, \d+ unread/ }).click();
  await expect(admin.getByRole('region', { name: 'Latest notifications' }).getByText('New booking request').first()).toBeVisible();
  await admin.getByRole('link', { name: 'See all notifications' }).click();
  await expect(admin.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await admin.locator('.ntf', { hasText: ref }).first().click();
  await expect(admin).toHaveURL(/\/admin\/bookings\/[0-9a-f-]{36}$/);
  bookingId = admin.url().split('/').pop()!;
  await admin.getByRole('button', { name: 'Send to the Chief Executive Officer' }).first().click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Send to the Chief Executive Officer' }).click();

  const ceo = await staffLogin(browser, CEO.email, CEO.password, undefined, CEO);
  await ceo.goto('/leader/notifications');
  await ceo.locator('.ntf', { hasText: 'Meeting request for you' }).first().click();
  await expect(ceo).toHaveURL(new RegExp(`/leader/requests/${bookingId}$`));
});

test('after confirmation the partner sees "Booking confirmed", opens it and marks all as read', async ({ browser }) => {
  const ceo = await staffLogin(browser, CEO.email, CEO.password, undefined, CEO);
  await ceo.request.post(`/api/v1/leadership/requests/${bookingId}/approve`, { headers: { 'X-CSRF-Token': await csrf(ceo) }, data: {} });
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  expect((await admin.request.post(`/api/v1/admin/bookings/${bookingId}/confirm`, { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { verified: true } })).ok()).toBe(true);
  const partner = await (await browser.newContext()).newPage();
  await partner.goto('/login');
  await partner.getByLabel('Mobile number').fill(PARTNER);
  await partner.getByRole('button', { name: 'Send OTP' }).click();
  let code: string | undefined;
  await expect.poll(() => (code = readFileSync(OUTBOX, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${PARTNER} `))?.split(' ')[1])).toBeTruthy();
  await partner.getByLabel('Digit 1').fill(code!);
  await partner.getByRole('button', { name: 'Log in' }).click();
  await partner.goto('/dashboard');
  await partner.getByRole('link', { name: /Notifications, \d+ unread/ }).click();
  await expect(partner.locator('.ntf', { hasText: 'Booking confirmed' }).first()).toBeVisible();
  await partner.locator('.ntf', { hasText: 'Booking confirmed' }).first().click();
  await expect(partner).toHaveURL(new RegExp(`/bookings/${ref}$`));
  await partner.goto('/notifications');
  await partner.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(partner.getByRole('tab', { name: 'Unread (0)' })).toBeVisible();
});

test('the Admin notification log shows Sent in-app rows and Skipped · Channel inactive external rows, without contact details; Reception has no bell', async ({ browser }) => {
  const admin = await staffLogin(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  await admin.goto('/admin/notifications');
  await admin.getByLabel('Booking Reference or recipient').fill(ref);
  await expect(admin.locator('tbody tr', { hasText: 'Skipped' }).first()).toBeVisible();
  await expect(admin.getByText('Channel inactive').first()).toBeVisible();
  await admin.locator('tbody tr', { hasText: 'SMS' }).first().getByRole('button', { name: 'Details' }).click();
  const panel = admin.getByRole('region', { name: 'Delivery details' });
  await expect(panel.getByText('No delivery attempted.')).toBeVisible();
  await expect(panel).not.toContainText('+91');
  const rec = await staffLogin(browser, REC.email, REC.password);
  await expect(rec.getByRole('heading', { name: 'Scan QR pass' }).first()).toBeVisible();
  await expect(rec.getByRole('button', { name: /Notifications/ })).toHaveCount(0);
});
