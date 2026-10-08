import { Browser, Page, expect, test } from '@playwright/test';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

/**
 * Phase 10 journeys (GitHub CI, real time). Needs a slot still bookable TODAY (IST); otherwise the journey is skipped
 * with a reason (Sundays, holidays, or after the last slot of the day).
 */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const RUN = String(Date.now());
const REC = { email: `e2e.rec10.${RUN}@sgk.test`, password: `E2E-rec10-${RUN}-pw` };
const csrf = async (p: Page) => (await p.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';
// Partners used ONLY by this file. Each test books today's first open slot, and the one-booking-per-partner-per-day
// rule would refuse it if another spec had already booked that partner today (e.g. leadership.spec's CEO suggestion can
// move partner C to today). Dedicated partners keep these tests deterministic without touching the rule.
const RECEPTION_PARTNER_1 = process.env.E2E_PARTNER_D_MOBILE ?? '9000000004';
const RECEPTION_PARTNER_2 = process.env.E2E_PARTNER_E_MOBILE ?? '9000000005';
const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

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
/** A confirmed booking for the first slot still open today, or null. */
async function confirmedToday(partner: Page, admin: Page): Promise<{ ref: string; id: string; link: string } | null> {
  const av = await (await partner.request.get(`/api/v1/availability?date=${todayIst()}`)).json();
  const cell = (av.cabins ?? []).flatMap((c: { code: string; slots: Array<{ code: string; state: string }> }) => c.slots.filter((s) => s.state === 'AVAILABLE').map((s) => [c.code, s.code]))[0];
  if (!cell) return null;
  const hold = await (await partner.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': await csrf(partner) }, data: { date: todayIst(), cabinCode: cell[0], slotCode: cell[1] } })).json();
  const b = await (await partner.request.post('/api/v1/bookings', { headers: { 'X-CSRF-Token': await csrf(partner) }, data: {
    holdId: hold.holdId, guests: [{ name: 'E2E Reception Guest', mobile: `94${RUN.slice(-8)}` }], purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [] } })).json();
  if (!b.referenceId) return null;
  const id = (await (await admin.request.get(`/api/v1/admin/bookings?tab=all&q=${b.referenceId}`)).json()).items[0].id;
  await admin.request.post(`/api/v1/admin/bookings/${id}/confirm`, { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { verified: true } });
  const link = (await (await partner.request.get(`/api/v1/bookings/${b.referenceId}/qr-pass`)).json()).link;
  return { ref: b.referenceId, id, link };
}

test.describe.configure({ mode: 'serial' });

test('Reception lands on the board, checks in from the card, completes with an outcome; partner sees the approved wording; old QR is not valid', async ({ browser }) => {
  const admin = await adminLogin(browser);
  await admin.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(admin) }, data: { fullName: 'E2E Reception 10', email: REC.email, role: 'RECEPTION', password: REC.password } });
  const partner = await partnerLogin(browser, RECEPTION_PARTNER_1);
  const bk = await confirmedToday(partner, admin);
  test.skip(!bk, 'No slot is still bookable today (IST) — Sunday, holiday or after the last slot.');

  const rec = await (await browser.newContext()).newPage();
  await rec.goto('/staff/login');
  await rec.getByLabel('Email').fill(REC.email);
  await rec.getByLabel('Password').fill(REC.password);
  await rec.getByRole('button', { name: 'Log in' }).click();
  await expect(rec).toHaveURL(/\/reception$/); // R24
  await expect(rec.getByRole('heading', { name: 'Reception', exact: true })).toBeVisible();
  await expect(rec.locator('.admin-bar nav a')).toHaveText(['Reception', 'Scan QR pass']);
  await expect(rec.getByRole('button', { name: /Notifications/ })).toHaveCount(0);
  await rec.getByLabel('Find a booking').fill(bk!.ref);
  await rec.getByRole('button', { name: 'Search' }).click();
  await expect(rec.getByText(/\+91 \d{5} ••\d{3}/).first()).toBeVisible(); // masked in search results

  const card = rec.locator('.rc', { hasText: bk!.ref });
  await card.getByRole('button', { name: 'Check in' }).click(); // board shortcut → the same pop-up (R21)
  const dlg = rec.getByRole('dialog');
  await expect(dlg.getByRole('button', { name: 'Check in' })).toBeDisabled();
  await dlg.getByLabel('Photo ID verified').check();
  await dlg.getByLabel(/is free and prepared/).check();
  await dlg.getByRole('button', { name: 'Check in' }).click();
  await expect(rec.getByRole('heading', { name: 'Checked in' })).toBeVisible();
  await rec.getByRole('button', { name: 'Done' }).click();
  const live = rec.locator('.rc', { hasText: bk!.ref });
  await live.getByRole('button', { name: 'Mark completed' }).click();
  await rec.getByLabel('Other').check();
  await rec.getByRole('dialog').getByRole('button', { name: 'Mark completed' }).click();
  await expect(rec.getByText('Add a note for "Other"')).toBeVisible();
  await rec.getByLabel(/^Notes/).fill('Wants revised plans');
  await rec.getByLabel('Follow-up required').check();
  await rec.getByLabel(/Follow-up date/).fill(todayIst());
  await rec.getByLabel('Owner').selectOption({ label: 'CEO office' });
  await rec.getByRole('dialog').getByRole('button', { name: 'Mark completed' }).click();
  await expect(rec.locator('.rc', { hasText: bk!.ref }).getByText(/Outcome: Other/)).toBeVisible();

  await partner.goto(`/bookings/${bk!.ref}`);
  await expect(partner.getByText('Meeting completed.')).toBeVisible();
  await expect(partner.getByText('Wants revised plans')).toHaveCount(0);
  await expect(partner.getByRole('link', { name: 'Show QR pass' })).toHaveCount(0);

  await rec.goto('/scan');
  await rec.getByLabel('Enter or paste the pass code').fill(bk!.link);
  await rec.getByRole('button', { name: 'Verify pass' }).click();
  await expect(rec.getByText('Pass not valid')).toBeVisible();
});

test('scan a valid pass, then open the booking and check in from the booking view (recorded as QR scan)', async ({ browser }) => {
  const admin = await adminLogin(browser);
  const partner = await partnerLogin(browser, RECEPTION_PARTNER_2);
  const bk = await confirmedToday(partner, admin);
  test.skip(!bk, 'No slot is still bookable today (IST).');
  const rec = await (await browser.newContext()).newPage();
  await rec.goto('/staff/login');
  await rec.getByLabel('Email').fill(REC.email);
  await rec.getByLabel('Password').fill(REC.password);
  await rec.getByRole('button', { name: 'Log in' }).click();
  await rec.locator('.admin-bar nav').getByRole('link', { name: 'Scan QR pass' }).click(); // the menu link (the board also has a Scan QR pass button)
  await rec.getByLabel('Enter or paste the pass code').fill(bk!.link);
  await rec.getByRole('button', { name: 'Verify pass' }).click();
  await expect(rec.getByText('Valid pass')).toBeVisible();
  await expect(rec.getByRole('button', { name: 'Check in' })).toHaveCount(0); // R5b: the result stays read-only
  await rec.getByRole('link', { name: 'Reception' }).click();
  await rec.locator('.rc', { hasText: bk!.ref }).getByRole('link', { name: 'Open booking' }).click();
  // D-15 (test race): "Open booking" is a client-side navigation — wait for the booking view before clicking its Check in,
  // otherwise the board card's own "Check in" button (still on screen) can be the one clicked.
  await expect(rec).toHaveURL(/\/reception\/bookings\//);
  await expect(rec.getByText('Reception booking view')).toBeVisible();
  await rec.getByRole('button', { name: 'Check in' }).click();
  await rec.getByRole('dialog').getByLabel('Photo ID verified').check();
  await rec.getByRole('dialog').getByLabel(/is free and prepared/).check();
  await rec.getByRole('dialog').getByRole('button', { name: 'Check in' }).click();
  await rec.getByRole('button', { name: 'Done' }).click();
  await expect(rec.getByText('QR scan')).toBeVisible();
  await partner.goto(`/bookings/${bk!.ref}`);
  await expect(partner.getByText('You’re checked in.')).toBeVisible();
});
