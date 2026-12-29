import { Page, expect, test } from '@playwright/test';

/**
 * D-09 — entering the whole 6-digit code at once: pasting it, the phone's suggestion above the keyboard and browser
 * autofill, in any of the six boxes, plus ordinary typing. Runs on every browser and viewport project. Needs only the
 * web server: the "Enter the code" screen is opened with a pending sign-in request in this tab and nothing is sent to
 * the API (the code is still checked by the server exactly as before; login.spec covers that).
 */
async function openCodeScreen(page: Page): Promise<void> {
  const now = Date.now();
  await page.addInitScript((pending) => sessionStorage.setItem('sgk_otp', JSON.stringify(pending)), {
    challengeId: '00000000-0000-4000-8000-000000000009',
    expiresAt: new Date(now + 5 * 60_000).toISOString(),
    resendAfter: new Date(now + 60_000).toISOString(),
    mobile: '9000000009',
  });
  await page.goto('/login/otp');
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
}

const box = (page: Page, n: number) => page.getByLabel(`Digit ${n}`);

async function expectCode(page: Page, code: string): Promise<void> {
  for (let i = 0; i < 6; i++) await expect(box(page, i + 1), `digit ${i + 1}`).toHaveValue(code[i] ?? '');
}

/**
 * A paste as the browser delivers it (the event a long-press "Paste" or Ctrl/Cmd+V produces), with the pasted text in
 * clipboardData. Built as a plain event with clipboardData attached, because Firefox and Safari ignore clipboardData
 * passed to the ClipboardEvent constructor in scripts (real pastes always carry it).
 */
async function paste(page: Page, n: number, text: string): Promise<void> {
  await box(page, n).focus();
  await box(page, n).evaluate((el, t) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { types: ['text/plain'], getData: (type: string) => (type.startsWith('text') ? t : '') } });
    el.dispatchEvent(event);
  }, text);
}

test.beforeEach(async ({ page }) => openCodeScreen(page));

test('a pasted code fills all six boxes, whichever box it is pasted into', async ({ page }) => {
  await paste(page, 1, '482913');
  await expectCode(page, '482913');
  await expect(box(page, 6)).toBeFocused();

  await paste(page, 4, '135790'); // a whole new code replaces the old one from the first box
  await expectCode(page, '135790');
});

test('only the digits of the pasted text are used', async ({ page }) => {
  await paste(page, 1, 'Your SGK code is 482 913');
  await expectCode(page, '482913');
  await paste(page, 2, 'no digits here');
  await expectCode(page, '482913');
});

test('a code inserted by the phone keyboard suggestion or autofill fills all boxes', async ({ page }) => {
  // Autofill (iPhone "From Mail", password managers): the browser sets the whole code into the first box.
  await box(page, 1).fill('482913');
  await expectCode(page, '482913');
  // Keyboard suggestion (Android clipboard chip): the keyboard commits the whole code as text into the focused box.
  await box(page, 3).focus();
  await page.keyboard.insertText('135790');
  await expectCode(page, '135790');
});

test('typing, overtyping one digit and backspace still work', async ({ page }) => {
  await box(page, 1).click();
  await box(page, 1).pressSequentially('123456');
  await expectCode(page, '123456');

  await box(page, 3).click();
  await page.keyboard.press('9'); // replaces the digit in box 3 and moves on
  await expectCode(page, '129456');
  await expect(box(page, 4)).toBeFocused();

  await box(page, 6).click();
  await page.keyboard.press('Backspace');
  await expectCode(page, '12945');
  await page.keyboard.press('Backspace'); // empty box: clears the box before it and moves there
  await expect(box(page, 5)).toBeFocused();
  await expectCode(page, '1294');
  await page.keyboard.press('7');
  await expectCode(page, '12947');
});

test('a real clipboard paste (Ctrl/Cmd+V) fills all boxes', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions can be granted to Chromium only');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('482913'));
  await box(page, 1).focus();
  await page.keyboard.press('ControlOrMeta+V');
  await expectCode(page, '482913');
});
