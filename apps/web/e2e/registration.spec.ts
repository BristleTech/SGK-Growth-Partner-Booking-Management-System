import { expect, test } from '@playwright/test';
import { enterCode, newOtpAfter, staffSecondFactor } from './support/auth';

/** Phase 3 journey: register → pending → Admin activates → partner sees Active with a GP ID. Runs after login.spec.ts. */
const SECRET_FILE = '/tmp/e2e-admin-totp-secret.txt';
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);

test.describe.configure({ mode: 'serial' });

test('a new Growth Partner registers, is activated by Admin and sees their GP ID', async ({ page, browser }) => {
  const mobile = `98${String(Date.now()).slice(-8)}`;
  await page.goto('/register');
  // WebKit CI (run 38684704457): "Full name" typed while the form was still hydrating was cleared ~20 ms later and Send
  // OTP showed "Enter your full name". Type only once the form is hydrated (data-hydrated, components/PartnerForm.tsx).
  await page.locator('form[data-hydrated="true"]').waitFor({ state: 'attached' });
  await page.getByLabel('Full name').fill('E2E Registrant');
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('Email').fill(`e2e.${mobile}@example.test`);
  await page.getByLabel(/^Age\*?$/).fill('39'); // not the consent text ("…manage my bookings…")
  await page.getByLabel('Gender').selectOption('FEMALE');
  await page.getByLabel('Category').selectOption({ label: 'Architect' });
  await page.getByLabel('Profile picture').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
  await page.getByLabel('Aadhaar document').setInputFiles({ name: 'aadhaar.pdf', mimeType: 'application/pdf', buffer: PDF });
  await page.getByLabel('PAN document').setInputFiles({ name: 'pan.jpg', mimeType: 'image/jpeg', buffer: JPEG });
  await page.getByRole('checkbox').check();
  await expect(page.getByLabel('Full name'), 'the full name is still in the form before Send OTP').toHaveValue('E2E Registrant');
  const code = await newOtpAfter(page, mobile, () => page.getByRole('button', { name: 'Send OTP' }).click());
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  await enterCode(page, code);
  await page.getByRole('button', { name: /Verify/ }).click();
  await expect(page.getByRole('heading', { name: /Your registration is with SGK/ })).toBeVisible();

  const admin = await (await browser.newContext()).newPage();
  await admin.goto('/staff/login');
  await admin.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await admin.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await admin.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(admin, SECRET_FILE);
  await admin.getByRole('link', { name: 'Growth Partners' }).click();
  await admin.getByPlaceholder('Search name, mobile or GP ID').fill('E2E Registrant');
  // open the row of THIS registrant (its mobile is unique to this run), not the first Review link of the list
  const row = admin.locator('tbody tr').filter({ has: admin.getByRole('cell', { name: `+91 ${mobile}`, exact: true }) });
  await expect(row).toHaveCount(1);
  await row.getByRole('link', { name: 'Review' }).click();
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('E2E Registrant');
  await expect(admin.getByText(`+91 ${mobile}`, { exact: true })).toBeVisible();
  await admin.getByRole('button', { name: 'View Aadhaar' }).click();
  await expect(admin.getByText('View only. This link expires in 5 minutes')).toBeVisible();
  await admin.getByRole('button', { name: 'Close' }).click();
  await admin.getByRole('button', { name: 'Activate account' }).click();
  await admin.getByRole('checkbox').check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Activate account' }).click();
  await expect(admin.getByText(/Account activated/)).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your account is active' })).toBeVisible();
  await expect(page.locator('.idchip')).toHaveText(/^SGP-GP-\d{6}$/);
});
