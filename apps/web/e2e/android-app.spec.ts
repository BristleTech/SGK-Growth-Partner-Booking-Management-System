import { expect, test } from '@playwright/test';
import { enterCode, fillPartnerMobile, partnerOtpLogin, staffSecondFactor } from './support/auth';

const PARTNER_MOBILE = process.env.E2E_PARTNER_MOBILE ?? '9000000001';

/** What the Android app (android/) and Google Play rely on from the website. */
test('the site names the Android app and its signing key for Google', async ({ request }) => {
  const res = await request.get('/.well-known/assetlinks.json');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/json');
  const [link] = await res.json();
  expect(link.target.package_name).toBe('com.shrigurukeshavprojects.growthpartner');
  for (const f of link.target.sha256_cert_fingerprints) expect(f).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  expect((await (await request.get('/manifest.webmanifest')).json()).start_url).toBe('/start');
});

test('the app opens on every log in when signed out, and on the person\'s own panel when signed in', async ({ page }) => {
  await page.goto('/start');
  await expect(page).toHaveURL(/\/$/);
  for (const name of ['Growth Partner log in', 'Investor log in', 'SGK staff log in']) await expect(page.getByRole('link', { name })).toBeVisible();
  await partnerOtpLogin(page, PARTNER_MOBILE);
  await page.goto('/start');
  await expect(page).toHaveURL(/\/account$/);
  await page.route('**/api/v1/auth/me', (r) => r.fulfill({ status: 200, json: { actorType: 'INVESTOR' } }));
  const investor = page.waitForRequest((r) => new URL(r.url()).pathname === '/investor');
  await page.goto('/start');
  await investor;
});

test('a bad connection is not shown as signed out', async ({ page }) => {
  await page.route('**/api/v1/auth/me', (r) => r.abort());
  await page.goto('/start');
  await expect(page.getByRole('heading', { name: 'Could not connect to SGK' })).toBeVisible();
  await page.unroute('**/api/v1/auth/me');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: 'Investor log in' })).toBeVisible();
});

test('anyone can find how to delete an account without signing in', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Delete account' }).click();
  await expect(page.getByRole('heading', { name: 'Delete your account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Email a deletion request' })).toHaveAttribute('href', /^mailto:/);
});

test('Admin turns on the demo login; the reviewer signs in, looks around and cannot book', async ({ page, browser }) => {
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, '/tmp/e2e-admin-totp-secret.txt');
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/settings');
  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Demo login for app reviewers' }) });
  await panel.getByRole('button', { name: /Turn on|Make a new code/ }).click();
  await expect(panel.getByRole('status')).toBeVisible();
  const [mobile, code] = await panel.getByRole('status').locator('b').allTextContents();

  const r = await (await browser.newContext()).newPage();
  await r.goto('/login');
  await fillPartnerMobile(r, mobile);
  await r.getByRole('button', { name: 'Send OTP' }).click();
  await enterCode(r, code);
  await r.getByRole('button', { name: 'Log in' }).click();
  await expect(r.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  await r.goto('/projects/invest');
  await expect(r.getByRole('heading').first()).toBeVisible();
  const csrf = (await r.context().cookies()).find((c) => c.name === 'sgk_csrf')!.value;
  const hold = await r.request.post('/api/v1/booking-holds', { headers: { 'X-CSRF-Token': csrf }, data: {} });
  expect((await hold.json()).error.code).toBe('DEMO_ACCOUNT');

  await panel.getByRole('button', { name: 'Turn off' }).click();
  await expect(panel.getByText('Off', { exact: true })).toBeVisible();
  await r.goto('/dashboard');
  await expect(r).toHaveURL(/\/login$/);
});
