import { expect, test } from '@playwright/test';
import { partnerOtpLogin } from './support/auth';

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
