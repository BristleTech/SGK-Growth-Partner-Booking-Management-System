import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { Page, expect, test } from '@playwright/test';

/**
 * Investor Portal and Project Manager screens on a phone, a tablet and a desktop. The API answers come from
 * support/irm-screens.json (recorded from a seeded test database, ids and contacts replaced), so the test needs only
 * the web server. Every screen: one H1, nothing wider than the screen, nothing hidden behind the menu, no serious
 * accessibility finding. The viewport comes from the sizes below, not from the Playwright project.
 */
const data = JSON.parse(readFileSync(join(__dirname, 'support', 'irm-screens.json'), 'utf8')) as {
  investor: Record<string, unknown>; pm: Record<string, unknown>; ids: Record<'deal' | 'project' | 'update' | 'sentBack' | 'request', string>;
};
const { ids } = data;
const SIZES = [
  { name: 'small phone', width: 320, height: 640, nav: 'bottom' },
  { name: 'phone', width: 390, height: 844, nav: 'bottom' },
  { name: 'tablet', width: 834, height: 1112, nav: 'side' },
  { name: 'tablet on its side', width: 1112, height: 834, nav: 'side' },
  { name: 'desktop', width: 1440, height: 900, nav: 'side' },
] as const;
const INVESTOR = ['/investor', '/investor/projects', '/investor/money', '/investor/profile', '/investor/notifications', '/investor/requests', '/investor/requests/new',
  `/investor/requests/${ids.request}`, `/investor/updates/${ids.update}`,
  ...['progress', 'approvals', 'materials', 'payments', 'returns', 'documents', 'contacts'].map((t) => `/investor/projects/${ids.deal}?tab=${t}`)];
const PM = ['/staff/irm', '/staff/irm/queue', '/staff/irm/notifications', `/staff/irm/projects/${ids.project}`, `/staff/irm/projects/${ids.project}/materials`, `/staff/irm/updates/${ids.sentBack}`];
const PHOTO = '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="960"><rect width="1280" height="960" fill="#8aa"/></svg>';

async function stub(page: Page, answers: Record<string, unknown>) {
  await page.route('**/api/v1/**', (route) => {
    const u = new URL(route.request().url());
    const path = u.pathname.replace('/api/v1', '');
    if (path.startsWith('/files/')) return route.fulfill({ contentType: 'image/svg+xml', body: PHOTO });
    const body = answers[path + u.search] ?? answers[path];
    return body === undefined ? route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not recorded' } } }) : route.fulfill({ json: body });
  });
}

async function noOverflow(page: Page, label: string) {
  const wide = await page.evaluate(() => {
    const limit = window.innerWidth + 1;
    const out = [...document.querySelectorAll('main *')].filter((e) => !e.closest('.inv-pills, .inv-hero') && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > limit);
    return { page: document.documentElement.scrollWidth - window.innerWidth, elements: out.slice(0, 5).map((e) => `${e.tagName}.${e.className}`) };
  });
  expect(wide.page, `${label}: the page is not wider than the screen`).toBeLessThanOrEqual(1);
  expect(wide.elements, `${label}: nothing is cut off on the right`).toEqual([]);
}

async function check(page: Page, url: string, nav: 'bottom' | 'side') {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('h1'), `${url}: one H1`).toHaveCount(1);
  await expect(page.locator('.banner-error'), `${url}: loaded`).toHaveCount(0);
  await noOverflow(page, url);
  const menu = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
  const main = (await page.locator('main').boundingBox())!;
  const vp = page.viewportSize()!;
  if (nav === 'bottom') {
    expect(Math.round(menu.width), `${url}: the menu spans the phone`).toBe(vp.width);
    expect(Math.round(menu.y + menu.height), `${url}: the menu is at the bottom`).toBe(vp.height);
  } else {
    expect(menu.x, `${url}: the menu is on the left`).toBe(0);
    expect(main.x, `${url}: the content is beside the menu`).toBeGreaterThanOrEqual(menu.width - 1);
    expect(main.width, `${url}: the content uses the screen`).toBeGreaterThan(Math.min(1200, vp.width - menu.width) - 2);
  }
}

for (const s of SIZES) {
  test.describe(`${s.name} (${s.width}×${s.height})`, () => {
    test.use({ viewport: { width: s.width, height: s.height } });
    test('investor sign-in', async ({ page }) => {
      await page.goto('/investor/login');
      await expect(page.getByRole('button', { name: 'Send code' })).toBeInViewport();
      await noOverflow(page, 'sign-in');
      const at = (s: number) => new Date(Date.now() + s * 1000).toISOString();
      await page.route('**/api/v1/auth/investor/request-otp', (r) => r.fulfill({ json: { challengeId: 'c', expiresAt: at(300), resendAfter: at(60) } }));
      await page.locator('form[data-hydrated="true"]').waitFor();
      await page.getByLabel('Mobile number').fill('9000000099');
      await page.getByRole('button', { name: 'Send code' }).click();
      await expect(page.getByLabel('Digit 6')).toBeVisible();
      await noOverflow(page, 'code');
      const box = (await page.getByLabel('Digit 6').boundingBox())!;
      expect(box.x + box.width, 'the last code box is clear of the edge').toBeLessThanOrEqual(s.width - 16);
    });
    test('investor screens', async ({ page }) => {
      await stub(page, data.investor);
      for (const u of INVESTOR) await check(page, u, s.nav);
    });
    test('Project Manager screens', async ({ page }) => {
      await stub(page, data.pm);
      for (const u of PM) await check(page, u, s.nav);
    });
  });
}

test('investor and Project Manager screens: no serious accessibility finding', async ({ page, context }) => {
  const pm = await context.newPage();
  await stub(page, data.investor);
  await stub(pm, data.pm);
  const found: string[] = [];
  for (const [p, urls] of [[page, ['/investor/login', ...INVESTOR]], [pm, PM]] as const) {
    for (const u of urls) {
      await p.goto(u);
      await p.waitForLoadState('networkidle');
      const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      found.push(...r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${u}: ${v.id} — ${v.nodes[0].html.slice(0, 140)}`));
    }
  }
  expect(found).toEqual([]);
});
