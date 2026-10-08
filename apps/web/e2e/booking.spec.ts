import { Browser, Page, expect, test } from '@playwright/test';
import { enterCode, newOtpAfter } from './support/auth';

/** Phase 5: the 5-step booking flow, the submitted page, withdraw, and two browsers racing for one slot. */
const A = process.env.E2E_PARTNER_MOBILE ?? '9000000001';
const B = process.env.E2E_PARTNER_B_MOBILE ?? '9000000002';

async function partnerLogin(browser: Browser, mobile: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  const code = await newOtpAfter(page, mobile, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('link', { name: 'Go to dashboard' }).click();
  return page;
}

/**
 * `slotLabel` matches the start of the slot button ("11:00 AM–12:00 PM …"), so it names exactly one slot. `date` picks an
 * exact date (default: the 4th bookable date shown to this partner).
 */
async function toDetails(page: Page, cabin: string, slotLabel: RegExp, date?: string) {
  await page.getByRole('link', { name: 'Book a cabin' }).first().click();
  await (date ? page.locator(`.day.ok[data-date="${date}"]`) : page.locator('.day.ok').nth(3)).click();
  await page.getByRole('button', { name: `Select ${cabin}` }).click();
  await page.locator('.slotbtn', { hasText: slotLabel }).click();
}

async function fillDetails(page: Page, guestMobile: string) {
  await page.getByLabel('Guest name').fill('Ramesh Rao');
  await page.getByLabel('Guest mobile').fill(guestMobile);
  await page.getByRole('button', { name: 'Land deal' }).click();
  await page.getByLabel('Purpose and agenda of your meeting').fill('Discuss joint development of a 2-acre plot near the ring road and next steps.');
  await page.getByRole('button', { name: 'No specific person' }).click();
  await page.getByRole('button', { name: /Tea \/ coffee/ }).click();
}

test.describe.configure({ mode: 'serial' });

test('a partner books a cabin in 5 steps, sees the reference, then withdraws the request', async ({ browser }) => {
  const page = await partnerLogin(browser, A);
  await toDetails(page, 'Lotus', /^11:00 AM–/);
  await fillDetails(page, '9811100001');
  await page.getByRole('button', { name: 'Review booking' }).click();
  await expect(page.getByText('Your slot is held for you while you review.')).toBeVisible();
  await page.getByRole('button', { name: 'Submit booking request' }).click();
  await expect(page.getByRole('heading', { name: 'Booking request submitted' })).toBeVisible();
  await expect(page.locator('#ref-id')).toHaveText(/^SGK-GP-\d{4}-\d{6}$/);
  await page.getByRole('link', { name: 'View booking' }).click();
  await page.getByRole('button', { name: 'Withdraw request' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw request' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
});

test('two partners racing for the same slot: the loser returns to slot selection with details kept', async ({ browser }) => {
  const a = await partnerLogin(browser, A);
  const b = await partnerLogin(browser, B);
  // Race for the SAME Date + Cabin + Slot: a date both partners can book (each partner's own bookings make other days
  // unavailable to that partner under the one-booking-per-day rule, so "the 4th bookable date" can differ between them).
  const okDates = async (p: Page) => { await p.getByRole('link', { name: 'Book a cabin' }).first().click(); await expect(p.locator('.day.ok').first()).toBeVisible(); const d = await p.locator('.day.ok').evaluateAll((els) => els.map((e) => e.getAttribute('data-date'))); await p.goto('/dashboard'); return d; };
  const bDates = await okDates(b);
  const date = (await okDates(a)).filter((d) => bDates.includes(d))[3];
  expect(date, 'a date bookable by both partners').toBeTruthy();
  for (const [p, m] of [[a, '9811100002'], [b, '9811100003']] as const) {
    await toDetails(p, 'Nandi', /^3:00 PM–/, date!);
    await fillDetails(p, m);
  }
  await a.getByRole('button', { name: 'Review booking' }).click();
  await expect(a.getByText('Your slot is held for you while you review.')).toBeVisible();
  await b.getByRole('button', { name: 'Review booking' }).click();
  await expect(b.getByText('This cabin slot was just taken. Choose another slot — your details are kept.')).toBeVisible();
  await expect(b.getByRole('heading', { name: /Choose a slot/ })).toBeVisible();
  await b.locator('.slotbtn', { hasText: /^4:00 PM–/ }).click();
  await expect(b.getByLabel('Guest name')).toHaveValue('Ramesh Rao');
});
