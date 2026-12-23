import { Browser, Page, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { OUTBOX, enterCode, staffSecondFactor } from './support/auth';

/** Staff management screen (Admin only): create, sign-in with authenticator set-up, edit, deactivate, reactivate. */
const ADMIN_SECRET = '/tmp/e2e-admin-totp-secret.txt';
const RUN = String(Date.now());
const MOBILE = `98${RUN.slice(-8)}`;
const MD = { name: `E2E Staff MD ${RUN}`, email: `e2e.staff.md.${RUN}@sgk.test`, password: `E2E-staff-md-${RUN}` };

async function adminLogin(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(process.env.E2E_ADMIN_EMAIL ?? 'e2e.admin@sgk.test');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? 'E2E-admin-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await staffSecondFactor(page, ADMIN_SECRET);
  await expect(page).toHaveURL(/\/admin$/); // Admin lands on the Dashboard
  return page;
}
const row = (page: Page, name: string) => page.locator('tr', { hasText: name });

test.describe.configure({ mode: 'serial' });

test('Admin creates an MD account; the MD sets up the authenticator; Admin edits, deactivates and reactivates it', async ({ browser }) => {
  const admin = await adminLogin(browser);
  await admin.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Staff' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Staff accounts' })).toBeVisible();
  // Admin accounts are read-only here (the First Admin cannot be changed or locked out from this screen).
  await expect(row(admin, 'E2E Admin').getByRole('button')).toHaveCount(0);

  // Admin accounts are not created here; Sub Admin, the leaders, Reception, the PRM teams and IRM Project Managers are. The password field is masked.
  await expect(admin.getByLabel('Role').last().locator('option')).toHaveText(['Sub Admin', 'MD', 'CEO', 'BDM', 'Reception', 'Internal team (PRM)', 'Legal (PRM)', 'Accounts (PRM)', 'Project Manager (IRM)']);
  await expect(admin.getByLabel('Password')).toHaveAttribute('type', 'password');
  await admin.getByLabel('Full name').last().fill(MD.name);
  await admin.getByLabel('Work email (used to sign in)').fill(MD.email);
  await admin.getByLabel('Password').fill('too-short');
  await admin.getByRole('button', { name: 'Create account' }).click();
  await expect(admin.getByText('Password must be at least 12 characters')).toBeVisible();
  await expect(admin.getByLabel('Password')).toHaveValue(''); // never kept after a failed attempt
  await admin.getByLabel('Password').fill(MD.password);
  await admin.getByRole('button', { name: 'Create account' }).click();
  await expect(admin.getByRole('status')).toContainText(`${MD.name} (MD) can now sign in`);
  await expect(admin.getByLabel('Password')).toHaveValue('');
  await expect(row(admin, MD.name)).toContainText('Not set up yet');

  // The same email cannot be used twice.
  await admin.getByLabel('Full name').last().fill('Duplicate');
  await admin.getByLabel('Work email (used to sign in)').fill(MD.email);
  await admin.getByLabel('Password').fill(MD.password);
  await admin.getByRole('button', { name: 'Create account' }).click();
  await expect(admin.getByText('This email is already in use.')).toBeVisible();

  // The new MD signs in and sets up the authenticator app (first sign-in), then sees Meeting requests.
  const md = await (await browser.newContext()).newPage();
  await md.goto('/staff/login');
  await md.getByLabel('Email').fill(MD.email);
  await md.getByLabel('Password').fill(MD.password);
  await md.getByRole('button', { name: 'Log in' }).click();
  await expect(md).toHaveURL(/\/staff\/second-factor\?setup=1/);
  await staffSecondFactor(md, { secret: '' });
  await expect(md.getByRole('link', { name: 'Meeting requests' })).toBeVisible(); // existing MD landing page
  // MD has no staff.manage permission.
  await md.goto('/admin/staff');
  await expect(md.getByText('You do not have permission to see this page.')).toBeVisible();

  await admin.reload();
  await expect(row(admin, MD.name)).toContainText('Set up');

  // Edit: mobile and role (role change signs the person out).
  await row(admin, MD.name).getByRole('button', { name: `Edit ${MD.name}` }).click();
  await admin.getByLabel('Mobile (optional)').first().fill(MOBILE);
  await admin.getByLabel('Role').first().selectOption('CEO');
  await admin.getByRole('button', { name: 'Save changes' }).click();
  await expect(admin.getByRole('status')).toContainText(`${MD.name} updated.`);
  await expect(row(admin, MD.name)).toContainText(`+91${MOBILE}`);
  await expect(row(admin, MD.name)).toContainText('CEO');

  // Deactivate (with confirmation), then reactivate.
  admin.once('dialog', (d) => void d.accept());
  await row(admin, MD.name).getByRole('button', { name: `Deactivate ${MD.name}` }).click();
  await expect(row(admin, MD.name)).toContainText('Inactive');
  await md.goto('/staff/login');
  await md.getByLabel('Email').fill(MD.email);
  await md.getByLabel('Password').fill(MD.password);
  await md.getByRole('button', { name: 'Log in' }).click();
  await expect(md).toHaveURL(/\/staff\/login/); // inactive accounts cannot sign in
  await row(admin, MD.name).getByRole('button', { name: `Activate ${MD.name}` }).click();
  await expect(row(admin, MD.name)).toContainText('Active');
});

test('A staff member changes their own password from the top bar', async ({ browser }) => {
  const R = { name: `E2E Reception ${RUN}`, email: `e2e.staff.rc.${RUN}@sgk.test`, password: `E2E-staff-rc-${RUN}`, next: `E2E-new-rc-${RUN}` };
  const admin = await adminLogin(browser);
  await admin.goto('/admin/staff');
  await admin.getByLabel('Full name').last().fill(R.name);
  await admin.getByLabel('Work email (used to sign in)').fill(R.email);
  await admin.getByLabel('Role').last().selectOption('RECEPTION');
  await admin.getByLabel('Password').fill(R.password);
  await admin.getByRole('button', { name: 'Create account' }).click();
  await expect(admin.getByRole('status')).toContainText(`${R.name} (Reception) can now sign in`);

  const rc = await (await browser.newContext()).newPage();
  const login = async (password: string) => {
    await rc.goto('/staff/login');
    await rc.getByLabel('Email').fill(R.email);
    await rc.getByLabel('Password').fill(password);
    await rc.getByRole('button', { name: 'Log in' }).click();
  };
  await login(R.password);
  await expect(rc).toHaveURL(/\/reception/);
  await rc.getByRole('link', { name: 'Change password' }).click();
  await expect(rc.getByRole('heading', { level: 1, name: 'Change password' })).toBeVisible();

  await rc.getByLabel('Current password').fill('not-the-password');
  await rc.getByLabel('New password', { exact: true }).fill(R.next);
  await rc.getByLabel('New password again').fill(R.next);
  await rc.getByRole('button', { name: 'Change password' }).click();
  await expect(rc.getByText('Your current password is incorrect')).toBeVisible();

  await rc.getByLabel('Current password').fill(R.password);
  await rc.getByRole('button', { name: 'Change password' }).click();
  await expect(rc.getByRole('heading', { level: 1, name: 'Password changed' })).toBeVisible();

  await rc.context().clearCookies();
  await login(R.password);
  await expect(rc.getByText('The email or password is incorrect.')).toBeVisible();
  await login(R.next);
  await expect(rc).toHaveURL(/\/reception/);
});

test('A staff member who forgot their password resets it with a code sent by email', async ({ browser }) => {
  const F = { name: `E2E Forgetful ${RUN}`, email: `e2e.staff.fp.${RUN}@sgk.test`, password: `E2E-staff-fp-${RUN}`, next: `E2E-reset-fp-${RUN}` };
  const admin = await adminLogin(browser);
  await admin.goto('/admin/staff');
  await admin.getByLabel('Full name').last().fill(F.name);
  await admin.getByLabel('Work email (used to sign in)').fill(F.email);
  await admin.getByLabel('Role').last().selectOption('RECEPTION');
  await admin.getByLabel('Password').fill(F.password);
  await admin.getByRole('button', { name: 'Create account' }).click();
  await expect(admin.getByRole('status')).toContainText(`${F.name} (Reception) can now sign in`);

  const page = await (await browser.newContext()).newPage();
  await page.goto('/staff/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Forgot password' })).toBeVisible();
  await page.getByLabel('Email').fill(F.email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeVisible();

  const codes = () => readFileSync(OUTBOX, 'utf8').split('\n').filter((l) => l.startsWith(`${F.email} `)).map((l) => l.split(' ')[1]);
  await expect.poll(() => codes().length).toBeGreaterThan(0);
  await enterCode(page, codes().at(-1)!);
  await page.getByLabel('New password', { exact: true }).fill(F.next);
  await page.getByLabel('New password again').fill(F.next);
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Password reset' })).toBeVisible();

  await page.getByRole('link', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill(F.email);
  await page.getByLabel('Password').fill(F.next);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/reception/);
});
