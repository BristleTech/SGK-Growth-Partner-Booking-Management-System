import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { Browser, Page, expect, test } from '@playwright/test';
import { authenticator } from 'otplib';

/**
 * Phase 12 — accessibility and layout on every primary screen, at the project's viewport (TS §43; T3).
 * Each screen: exactly one H1, no horizontal page overflow, and zero axe-core findings of impact "serious" or
 * "critical" (WCAG 2.0/2.1 A and AA rules). Findings are attached to the report for review.
 */
const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';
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
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByRole('button', { name: 'Send OTP' }).click();
  let code: string | undefined;
  await expect.poll(() => (code = readFileSync(OUTBOX, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${mobile} `))?.split(' ')[1])).toBeTruthy();
  await page.getByLabel('Digit 1').fill(code!);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  return page;
}
async function staff(browser: Browser, email: string, password: string, secretFile?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  if (secretFile) {
    await page.waitForTimeout(500);
    const setup = page.locator('.secret');
    if (await setup.count()) writeFileSync(secretFile, ((await setup.textContent()) ?? '').trim());
    await page.getByLabel('Digit 1').fill(authenticator.generate(readFileSync(secretFile, 'utf8').trim()));
    await page.getByRole('button', { name: /log in/i }).click();
  }
  await page.waitForLoadState('networkidle');
  return page;
}

test.describe.configure({ mode: 'serial' });

test('public screens: login, OTP entry, registration, staff login', async ({ page }) => {
  for (const u of ['/login', '/register', '/staff/login']) { await page.goto(u); await check(page, u); }
});

test('Growth Partner screens', async ({ browser }) => {
  const p = await partner(browser, process.env.E2E_PARTNER_B_MOBILE ?? '9000000002');
  for (const u of ['/dashboard', '/book', '/bookings', '/notifications', '/profile']) { await p.goto(u); await check(p, u); }
});

test('Admin screens', async ({ browser }) => {
  const a = await staff(browser, process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test', process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1', ADMIN_SECRET);
  for (const u of ['/admin', '/admin/bookings', '/admin/calendar', '/admin/partners', '/admin/guests', '/admin/settings', '/admin/inbox', '/admin/notifications',
    '/admin/reports', '/admin/audit', '/admin/system', '/admin/bookings/new', '/reception', '/scan']) { await a.goto(u); await check(a, `admin ${u}`); }
  // accounts for the Reception and leader checks below
  await a.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(a) }, data: { fullName: 'E2E Reception 12', email: REC.email, role: 'RECEPTION', password: REC.password } });
  if (!existsSync(MD.secret)) await a.request.post('/api/v1/admin/staff', { headers: { 'X-CSRF-Token': await csrf(a) }, data: { fullName: 'E2E MD', email: MD.email, role: 'MD', password: MD.password } });
});

test('Reception and leader screens', async ({ browser }) => {
  const r = await staff(browser, REC.email, REC.password);
  for (const u of ['/reception', '/scan']) { await r.goto(u); await check(r, `reception ${u}`); }
  const md = await staff(browser, MD.email, MD.password, MD.secret);
  for (const u of ['/leader', '/leader/notifications']) { await md.goto(u); await check(md, `leader ${u}`); }
});

test('keyboard only: a partner signs in using only the keyboard; focus is always visible', async ({ page }) => {
  const mobile = process.env.E2E_PARTNER_A_MOBILE ?? '9000000001';
  await page.goto('/login');
  await page.keyboard.press('Tab');
  let found = false;
  for (let i = 0; i < 15 && !found; i++) {
    found = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('autocomplete') === 'tel' || (document.activeElement as HTMLInputElement | null)?.type === 'tel');
    if (!found) await page.keyboard.press('Tab');
  }
  expect(found, 'the mobile-number field is reachable with Tab').toBe(true);
  const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement as Element); return `${s.outlineStyle}|${s.outlineWidth}|${s.boxShadow}`; });
  expect(outline, 'the focused field shows a visible focus indicator').not.toBe('none|0px|none');
  await page.keyboard.type(mobile);
  await page.keyboard.press('Enter');
  let code: string | undefined;
  await expect.poll(() => (code = readFileSync(OUTBOX, 'utf8').trim().split('\n').reverse().find((l) => l.startsWith(`+91${mobile} `))?.split(' ')[1])).toBeTruthy();
  await expect(page.getByLabel('Digit 1')).toBeFocused();
  await page.keyboard.type(code!);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
});
