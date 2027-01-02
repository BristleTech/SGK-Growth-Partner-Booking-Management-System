import { existsSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { Browser, Page, expect, test } from '@playwright/test';
import { LOGIN_FORM_READY, newOtpAfter, partnerOtpLogin, staffSecondFactor } from './support/auth';

/**
 * Phase 12 — accessibility and layout on every primary screen, at the project's viewport (TS §43; T3).
 * Each screen: exactly one H1, no horizontal page overflow, and zero axe-core findings of impact "serious" or
 * "critical" (WCAG 2.0/2.1 A and AA rules). Findings are attached to the report for review.
 */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const MD = { email: 'e2e.md@sgk.test', password: 'E2E-md-password-123', secret: '/tmp/e2e-md-totp-secret.txt' };
const RUN = String(Date.now());
const REC = { email: `e2e.rec12.${RUN}@sgk.test`, password: `E2E-rec12-${RUN}-pw` };
const csrf = async (p: Page) => (await p.context().cookies()).find((c) => c.name === 'sgk_csrf')?.value ?? '';

async function check(page: Page, label: string) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('h1'), `${label}: exactly one H1`).toHaveCount(1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: no horizontal overflow (page is ${overflow}px wider than the screen)`).toBeLessThanOrEqual(1);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const blocking = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  await test.info().attach(`axe-${label.replace(/\W+/g, '-')}.json`, { body: JSON.stringify(axe.violations, null, 2), contentType: 'application/json' });
  expect(blocking.map((v) => `${v.impact}: ${v.id} — ${v.help} (${v.nodes.length} element(s))`), `${label}: serious/critical accessibility findings`).toEqual([]);
}
async function partner(browser: Browser, mobile: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await partnerOtpLogin(page, mobile);
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  return page;
}
async function staff(browser: Browser, email: string, password: string, secretFile?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  if (secretFile) await staffSecondFactor(page, secretFile);
  await page.waitForLoadState('networkidle');
  return page;
}

/**
 * Open a screen for the sweep. If the page is already showing that screen (a role's landing page right after sign-in),
 * it is checked as it is: re-loading the same URL races Next.js's own history.replaceState for that URL during hydration,
 * which WebKit reports as "navigation … interrupted by another navigation" to the same address.
 */
async function open(page: Page, url: string) {
  if (new URL(page.url()).pathname !== url) await page.goto(url);
}

test.describe.configure({ mode: 'serial' });

test('public screens: home, login, OTP entry, registration, staff login, privacy policy, delete account', async ({ page }) => {
  for (const u of ['/', '/login', '/register', '/staff/login', '/privacy', '/delete-account']) { await page.goto(u); await check(page, u); }
});

test('/book date calendar: grid > row > gridcell structure; arrow keys move between bookable dates (D-10)', async ({ browser }) => {
  const p = await partner(browser, process.env.E2E_PARTNER_B_MOBILE ?? '9000000002');
  // The grid and weekday headers render at once; the month's dates arrive afterwards from /availability/calendar.
  // Wait until the displayed month is fully loaded — one date button per day of the month the page requested.
  const monthLoaded = p.waitForResponse((r) => r.url().includes('/api/v1/availability/calendar?month=') && r.ok());
  await p.goto('/book');
  const month = new URL((await monthLoaded).url()).searchParams.get('month')!; // "YYYY-MM"
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const grid = p.getByRole('grid', { name: 'Choose a date' });
  await expect(grid.locator('button.day')).toHaveCount(daysInMonth);
  await expect(grid.getByRole('columnheader')).toHaveCount(7);
  await expect(grid.getByRole('row').first().getByRole('columnheader')).toHaveCount(7);
  const rows = await grid.getByRole('row').count();
  for (let r = 1; r < rows; r++) { // every week row holds gridcells only (≤ 7) and every date button sits inside one
    const cells = grid.getByRole('row').nth(r).getByRole('gridcell');
    expect(await cells.count()).toBeGreaterThan(0);
    expect(await cells.count()).toBeLessThanOrEqual(7);
  }
  expect(await grid.locator('button').count()).toBe(await grid.getByRole('gridcell').locator('button').count());
  const bookable = grid.locator('button.day:not([disabled])');
  const first = await bookable.nth(0).getAttribute('data-date');
  const second = await bookable.nth(1).getAttribute('data-date');
  await bookable.nth(0).focus();
  await p.keyboard.press('ArrowRight');
  await expect(p.locator(':focus')).toHaveAttribute('data-date', second!);
  await p.keyboard.press('ArrowLeft');
  await expect(p.locator(':focus')).toHaveAttribute('data-date', first!);
  await p.keyboard.press('Tab'); // Tab still moves through the dates as before
  await expect(p.locator(':focus')).toHaveAttribute('data-date', second!);
  await p.keyboard.press('Enter'); // choosing a date by keyboard opens the cabin step
  await expect(p.getByRole('heading', { name: /^Choose your cabin/ })).toBeVisible();
});

test('Growth Partner screens', async ({ browser }) => {
  const p = await partner(browser, process.env.E2E_PARTNER_B_MOBILE ?? '9000000002');
  for (const u of ['/dashboard', '/book', '/bookings', '/notifications', '/profile']) { await p.goto(u); await check(p, u); }
  // D-12: on /profile the single H1 is the partner's name
  await expect(p.getByRole('heading', { level: 1 })).toHaveText('E2E Partner B');
});

test('Admin screens', async ({ browser }) => {
  const a = await staff(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  await expect(a).toHaveURL(/\/admin$/); // Admin's landing page (Phase 11) has settled before the sweep starts
  for (const u of ['/admin', '/admin/bookings', '/admin/calendar', '/admin/partners', '/admin/guests', '/admin/staff', '/admin/settings', '/admin/inbox', '/admin/notifications',
    '/admin/reports', '/admin/audit', '/admin/system', '/admin/bookings/new', '/reception', '/scan']) { await open(a, u); await check(a, `admin ${u}`); }
  // D-13: the Cabin calendar has its page heading (visually hidden, approved prototype wording)
  await a.goto('/admin/calendar');
  await expect(a.getByRole('heading', { level: 1 })).toHaveText(/^Cabin calendar · /);
  // D-14: the bookings table's scroll area is a named Tab stop; where it scrolls, the arrow keys scroll it
  await a.goto('/admin/bookings');
  const region = a.getByRole('region', { name: 'Booking requests' });
  await expect(region).toHaveAttribute('tabindex', '0');
  await region.focus();
  await expect(region).toBeFocused();
  if (await region.evaluate((el) => el.scrollWidth > el.clientWidth)) {
    await a.keyboard.press('ArrowRight');
    await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  }
  // accounts for the Reception and leader checks below
  await a.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(a) }, data: { fullName: 'E2E Reception 12', email: REC.email, role: 'RECEPTION', password: REC.password } });
  if (!existsSync(MD.secret)) await a.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(a) }, data: { fullName: 'E2E MD', email: MD.email, role: 'MD', password: MD.password } });
});

test('Reception and leader screens', async ({ browser }) => {
  const r = await staff(browser, REC.email, REC.password);
  await expect(r).toHaveURL(/\/reception$/); // Reception's landing page (R24) has settled before the sweep starts
  for (const u of ['/reception', '/scan']) { await open(r, u); await check(r, `reception ${u}`); }
  const md = await staff(browser, MD.email, MD.password, MD.secret);
  for (const u of ['/leader', '/leader/notifications']) { await md.goto(u); await check(md, `leader ${u}`); }
});

test('keyboard only: a partner signs in using only the keyboard; focus is always visible', async ({ page }) => {
  const mobile = process.env.E2E_PARTNER_A_MOBILE ?? '9000000001';
  await page.goto('/login');
  await page.locator(LOGIN_FORM_READY).waitFor({ state: 'attached' }); // typed keys reach the form only once it is hydrated
  await page.keyboard.press('Tab');
  let found = false;
  for (let i = 0; i < 15 && !found; i++) {
    // the focused element is the field labelled "Mobile number" (autocomplete is tel-national, numeric keypad)
    found = await page.evaluate(() => ((document.activeElement as HTMLInputElement | null)?.labels?.[0]?.textContent ?? '').startsWith('Mobile number'));
    if (!found) await page.keyboard.press('Tab');
  }
  expect(found, 'the mobile-number field is reachable with Tab').toBe(true);
  // the focus ring is on the focused field itself or, for fields with a prefix (+91), on its .input-group wrapper
  const outline = await page.evaluate(() => {
    const el = document.activeElement as Element;
    const ring = (e: Element) => { const s = getComputedStyle(e); return `${s.outlineStyle}|${s.outlineWidth}|${s.boxShadow}`; };
    const own = ring(el);
    const wrap = el.closest('.input-group');
    return own !== 'none|0px|none' || !wrap ? own : ring(wrap);
  });
  expect(outline, 'the focused field shows a visible focus indicator').not.toBe('none|0px|none');
  await page.keyboard.type(mobile);
  const code = await newOtpAfter(page, mobile, () => page.keyboard.press('Enter'));
  // the code screen (approved design) does not auto-focus; a keyboard user Tabs to the first code box
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  let onDigit1 = false;
  for (let i = 0; i < 15 && !onDigit1; i++) {
    await page.keyboard.press('Tab');
    onDigit1 = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Digit 1');
  }
  expect(onDigit1, 'the first code box is reachable with Tab').toBe(true);
  expect(await page.evaluate(() => { const s = getComputedStyle(document.activeElement as Element); return `${s.outlineStyle}|${s.outlineWidth}|${s.boxShadow}`; }),
    'the focused code box shows a visible focus indicator').not.toBe('none|0px|none');
  await page.keyboard.type(code!);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
});
