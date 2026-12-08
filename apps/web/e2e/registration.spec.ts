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
  // WebKit CI (run 38684704457): text typed while the form was still hydrating was cleared ~20 ms later. Type only once
  // the form is hydrated (data-hydrated, app/register/page.tsx).
  await page.locator('form[data-hydrated="true"]').waitFor({ state: 'attached' });
  // Registration form V2 (2026-12-08), Step 1
  await page.getByLabel('Passport size photo').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
  await page.getByLabel('Full name (as per Aadhaar)').fill('E2E Registrant');
  await page.getByLabel("Father's name").fill('E2E Father');
  await page.getByLabel('Date of birth').fill('1987-03-21');
  await page.getByLabel('Mobile number (WhatsApp)').fill(mobile);
  await page.getByLabel('Email ID').fill(`e2e.${mobile}@example.test`);
  await page.getByLabel('Gender').selectOption('FEMALE');
  await page.getByLabel('Category').selectOption({ label: 'Architect' });
  await page.getByLabel('Current address: house no., street, area').fill('12, 4th Cross, Jayanagar');
  await page.getByLabel(/^City\b/).fill('Bengaluru');
  await page.getByLabel(/^District\b/).fill('Bengaluru Urban');
  await page.getByLabel(/^State\b/).fill('Karnataka');
  await page.getByLabel('PIN code').fill('560041');
  await page.getByLabel('Qualification').fill('B.Arch');
  await page.getByLabel('Organisation or business name').fill('E2E Studio');
  await page.getByLabel(/^Designation\b/).fill('Principal');
  await page.getByLabel('Industry').fill('Architecture');
  await page.getByLabel('Total professional experience').fill('12 years');
  await page.getByLabel('PAN card').setInputFiles({ name: 'pan.jpg', mimeType: 'image/jpeg', buffer: JPEG });
  await page.getByLabel('PAN number').fill('abcde1234f');
  await page.getByLabel('Aadhaar card').setInputFiles({ name: 'aadhaar.pdf', mimeType: 'application/pdf', buffer: PDF });
  await page.getByLabel('Aadhaar: last 4 digits').fill('4321');
  await page.getByLabel('Cancelled cheque / passbook / bank statement').setInputFiles({ name: 'cheque.pdf', mimeType: 'application/pdf', buffer: PDF });
  await page.getByLabel('Nominee name').fill('E2E Nominee');
  await page.getByLabel('Nominee relation').selectOption('Spouse');
  await page.getByLabel('Nominee mobile number').fill(`8${mobile.slice(1)}`);
  await page.getByLabel(/account is in my own name/).check();
  await page.getByRole('button', { name: 'Next' }).click();
  // Step 2
  await expect(page.getByText('Step 2 of 2')).toBeVisible();
  await page.getByLabel(/Terms and Conditions of Engagement and accept/).check();
  await page.getByLabel(/Non-Disclosure Agreement and accept/).check();
  await page.getByLabel('Signature').setInputFiles({ name: 'sign.png', mimeType: 'image/png', buffer: PNG });
  await page.getByLabel(/all the information given above is true/).check();
  const code = await newOtpAfter(page, mobile, () => page.getByRole('button', { name: 'Submit form' }).click());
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
