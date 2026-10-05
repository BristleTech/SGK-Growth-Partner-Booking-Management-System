import { readFileSync, writeFileSync } from 'node:fs';
import { Browser, Page, expect, test } from '@playwright/test';
import jsQR from 'jsqr';
import { authenticator } from 'otplib';
import { PNG } from 'pngjs';

/**
 * Phase 8 journeys (GitHub CI). Bookings are made for a future date so the result is deterministic:
 * scanning shows "Not valid today" (QR_EXPIRED) with the reference; after cancellation, "Pass not valid".
 * The VALID meeting-day result is covered by the API tests with a controlled clock.
 */
const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const PARTNER = process.env.E2E_PARTNER_C_MOBILE ?? '9000000003';
const RECEPTION_EMAIL = 'e2e.reception@sgk.test';
const RECEPTION_PASSWORD = `E2E-rec-${Date.now()}-pw`; // generated per run; never a real credential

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
  await expect(page.getByRole('heading', { name: /Signed in as|^Good (morning|afternoon|evening),/ })).toBeVisible(); // Phase 11: Admin lands on the Dashboard
  return page;
}
const csrf = async (p: Page) => (await p.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';

test.describe.configure({ mode: 'serial' });
let ref = '';
let link = '';
let bookingId = '';

test('Admin confirms → the partner opens Show QR pass; the on-screen QR decodes to the pass link', async ({ browser }) => {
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
  const hold = await (await partner.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': await csrf(partner) }, data: { date: days[9], cabinCode: 'CAB-SURYA', slotCode: 'SGK-07' } })).json();
  const b = await (await partner.request.post('/api/v1/bookings', { headers: { 'X-CSRF-Token': await csrf(partner) }, data: {
    holdId: hold.holdId, guests: [{ name: 'E2E QR Guest', mobile: `96${String(Date.now()).slice(-8)}` }], purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [] } })).json();
  ref = b.referenceId;
  const admin = await adminLogin(browser);
  const list = await (await admin.request.get(`/api/v1/admin/bookings?tab=all&q=${ref}`)).json();
  bookingId = list.items[0].id;
  expect((await admin.request.post(`/api/v1/admin/bookings/${bookingId}/confirm`, { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { verified: true } })).ok()).toBe(true);

  await partner.goto(`/bookings/${ref}`);
  await partner.getByRole('link', { name: 'Show QR pass' }).click();
  await expect(partner.getByRole('heading', { name: 'Show at SGK reception' })).toBeVisible();
  await expect(partner.getByText(ref)).toBeVisible();
  link = (await (await partner.request.get(`/api/v1/bookings/${ref}/qr-pass`)).json()).link;
  const png = PNG.sync.read(await partner.locator('.qr-box').screenshot());
  expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(link);
  await expect(partner.getByRole('button', { name: /download|save|print/i })).toHaveCount(0);

  // a Reception account for the next tests (per-run password)
  const r = await admin.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { fullName: 'E2E Reception', email: RECEPTION_EMAIL, role: 'RECEPTION', password: RECEPTION_PASSWORD } });
  expect([201, 409]).toContain(r.status());
});

test('Reception sees only Scan QR pass; typing the code shows the approved result', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(RECEPTION_EMAIL);
  await page.getByLabel('Password').fill(RECEPTION_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Scan QR pass' }).first()).toBeVisible();
  await expect(page.locator('.admin-bar nav a')).toHaveCount(1);
  await page.getByLabel('Enter or paste the pass code').fill(link);
  await page.getByRole('button', { name: 'Verify pass' }).click();
  await expect(page.getByText('Not valid today')).toBeVisible(); // future meeting day
  await expect(page.getByText(ref)).toBeVisible();
});

test('a phone opening the link sees Staff sign-in required, then returns to the pass after Reception signs in; after cancellation the pass is not valid', async ({ browser }) => {
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const path = new URL(link).pathname;
  await phone.goto(path);
  await expect(phone.getByRole('heading', { name: 'Staff sign-in required' })).toBeVisible();
  await expect(phone.getByText(ref)).toHaveCount(0);
  await phone.getByLabel('Email').fill(RECEPTION_EMAIL);
  await phone.getByLabel('Password').fill(RECEPTION_PASSWORD);
  await phone.getByRole('button', { name: 'Log in and open pass' }).click();
  await expect(phone.getByText('Not valid today')).toBeVisible();
  expect(new URL(phone.url()).pathname).toBe(path);

  const admin = await adminLogin(browser);
  await admin.request.post(`/api/v1/admin/bookings/${bookingId}/cancel`, { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { reasonCode: 'OFFICE_CLOSURE' } });
  await phone.reload();
  await expect(phone.getByText('Pass not valid')).toBeVisible();
  await expect(phone.getByText(ref)).toHaveCount(0);
});
