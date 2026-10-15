import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Page, Request, Response, expect } from '@playwright/test';
import { authenticator } from 'otplib';

/**
 * Phase 12 — shared sign-in steps for the browser tests. Test infrastructure only: the approved OTP, authenticator,
 * session and lockout rules are exercised unchanged; nothing here bypasses them.
 */
export const OUTBOX = process.env.OTP_TEST_OUTBOX_FILE ?? '/tmp/otp-outbox.txt';

/**
 * Types a 6-digit code into the six single-digit boxes the way a person does: focus "Digit 1", then press the digits
 * one by one and let the component move to the next box. (Filling the whole code into "Digit 1" does not work: each
 * box accepts one character, so the browser keeps only the first digit.) Then checks that every box holds its digit.
 */
export async function enterCode(page: Page, code: string): Promise<void> {
  expect(code, 'a 6-digit code').toMatch(/^\d{6}$/);
  const first = page.getByLabel('Digit 1');
  await first.click();
  await first.pressSequentially(code);
  for (let i = 0; i < 6; i++) await expect(page.getByLabel(`Digit ${i + 1}`), `digit ${i + 1} of the code`).toHaveValue(code[i]);
}

/** Every code written to the OTP test outbox for this mobile, oldest first. */
export function outboxCodes(mobile: string, file: string = OUTBOX): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith(`+91${mobile} `)).map((l) => l.split(' ')[1]);
}

/** The two addresses that issue a partner OTP: login (and its resend) and registration. */
export const OTP_REQUEST_PATHS = ['/api/v1/auth/gp/request-otp', '/api/v1/growth-partners/register/request-otp'];

/**
 * True only for a POST to an OTP-request address whose JSON body carries THIS mobile number. Requests from other pages
 * are never seen (listeners are per page); other addresses and other mobiles are ignored.
 */
export function isOtpRequestFor(req: Pick<Request, 'method' | 'url' | 'postData'>, mobile: string): boolean {
  if (req.method() !== 'POST') return false;
  let path: string;
  try {
    path = new URL(req.url()).pathname;
  } catch {
    return false;
  }
  if (!OTP_REQUEST_PATHS.includes(path)) return false;
  try {
    const sent = String((JSON.parse(req.postData() ?? '{}') as { mobile?: unknown }).mobile ?? '');
    return sent.replace(/\D/g, '').slice(-10) === mobile;
  } catch {
    return false;
  }
}

/** What happened to the OTP request a single click (or key press) caused. */
export type OtpExchange =
  | { kind: 'response'; status: number; body: unknown }
  | { kind: 'network-failure'; error: string }
  | { kind: 'form-refused'; message: string }
  | { kind: 'no-request' }
  | { kind: 'no-response' };

/** The login form's own message when the mobile number it holds is not valid (no OTP request is then sent). */
export const MOBILE_FORMAT_ERROR = 'Enter a 10-digit mobile number';

interface ApiErrorBody { error?: { code?: unknown; message?: unknown; requestId?: unknown; details?: { resendAfter?: unknown } } }
const errorPart = (body: unknown) => ((body ?? {}) as ApiErrorBody).error ?? {};
/** Server-provided text only (the API's fixed, user-facing messages), one line, length-limited. Never the request body. */
const safeText = (v: unknown, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * How long to wait before asking again after OTP_RESEND_COOLDOWN: until the server's own `resendAfter` time (the
 * approved 60-second rule, unchanged) plus a small margin. Without a usable `resendAfter`, 5 seconds.
 */
export function cooldownWaitMs(body: unknown, now: number, marginMs = 500): number {
  const at = Date.parse(String(errorPart(body).details?.resendAfter ?? ''));
  if (Number.isNaN(at)) return 5_000;
  return Math.max(marginMs, at - now + marginMs);
}

/**
 * Runs `send` and reports the OTP request it caused. The listeners are attached BEFORE `send` and removed afterwards.
 * Only a request matching {@link isOtpRequestFor} is followed, and only that request's own response or failure counts.
 * The wait for a response starts when `send` has finished (Playwright bounds the click itself).
 * `refused` (optional) is checked every 100 ms while no matching request has been seen: if it returns a message, the
 * page has refused to send (e.g. its own validation error) and the result is reported at once instead of after the timeout.
 */
export async function observeOtpRequest(page: Page, mobile: string, send: () => Promise<unknown>, timeoutMs: number, refused?: () => Promise<string | null>): Promise<OtpExchange> {
  const mine = new Set<Request>();
  let settle!: (e: OtpExchange) => void;
  let settled = false;
  const done = new Promise<OtpExchange>((resolve) => { settle = (e) => { settled = true; resolve(e); }; });
  const onRequest = (r: Request) => { if (isOtpRequestFor(r, mobile)) mine.add(r); };
  const onResponse = async (res: Response) => {
    if (!mine.has(res.request())) return;
    let body: unknown = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    settle({ kind: 'response', status: res.status(), body });
  };
  const onFailed = (r: Request) => { if (mine.has(r)) settle({ kind: 'network-failure', error: safeText(r.failure()?.errorText ?? 'unknown network error') }); };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  let timer: NodeJS.Timeout | undefined;
  try {
    await send();
    timer = setTimeout(() => settle(mine.size ? { kind: 'no-response' } : { kind: 'no-request' }), timeoutMs);
    if (refused) {
      void (async () => {
        while (!settled) {
          const message = mine.size ? null : await refused().catch(() => null);
          if (message && !mine.size) settle({ kind: 'form-refused', message });
          else await new Promise((r) => setTimeout(r, 100));
        }
      })();
    }
    return await done;
  } finally {
    settled = true;
    if (timer) clearTimeout(timer);
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
  }
}

/** Where the page is and what it shows — for failure messages. Mobile numbers here are fixed test numbers. */
async function pageState(page: Page): Promise<string> {
  try {
    const url = page.url();
    const field = await page.getByLabel('Mobile number').first().inputValue({ timeout: 1_000 }).catch(() => '(not found)');
    const alerts = (await page.locator('[role="alert"]').allTextContents().catch(() => [] as string[])).map((t) => safeText(t, 120)).filter(Boolean);
    return `Page: ${url}. Mobile number field: "${field}". Visible alerts: ${alerts.length ? alerts.map((a) => `"${a}"`).join(', ') : 'none'}.`;
  } catch {
    return 'Page state unavailable (page closed).';
  }
}

export interface OtpWaitOptions {
  outboxFile?: string;
  /** Wait for the request's response after the click (default 15 s). */
  requestTimeoutMs?: number;
  /** Wait for the code in the outbox after a successful response (default 10 s). */
  outboxTimeoutMs?: number;
  /** Upper bound for the whole call, cooldown waits included (default 75 s: one 60-second cooldown plus margin). */
  deadlineMs?: number;
  cooldownMarginMs?: number;
}

/**
 * Runs `send` (the click or key press that asks for an OTP) and returns the code created BY THAT REQUEST. The number of
 * outbox entries for the mobile is recorded first and only an entry added afterwards is accepted, so an older, already
 * used code is never returned.
 *
 * Phase 13: the helper follows the actual `POST …/request-otp` exchange instead of guessing from the screen:
 * - success → wait for the new code in the outbox;
 * - 429 OTP_RESEND_COOLDOWN → the approved 60-second rule stays in force: wait until the server's `resendAfter`, then ask
 *   again (a refused request creates no code and counts towards no limit), within `deadlineMs`;
 * - any other answer, a network failure, no request at all, or no response → fail at once with the HTTP status, the
 *   server's error code / message / request id, and the page state. No OTP value is ever put in a message.
 * - the form shows its own "Enter a 10-digit mobile number" error → fail at once (no request will ever be sent).
 */
export async function newOtpAfter(page: Page, mobile: string, send: () => Promise<unknown>, opts: OtpWaitOptions = {}): Promise<string> {
  const o = { outboxFile: OUTBOX, requestTimeoutMs: 15_000, outboxTimeoutMs: 10_000, deadlineMs: 75_000, cooldownMarginMs: 500, ...opts };
  const before = outboxCodes(mobile, o.outboxFile).length;
  const deadline = Date.now() + o.deadlineMs;
  const who = `OTP request for ${mobile}`;
  const formError = page.locator('[role="alert"]').filter({ hasText: MOBILE_FORMAT_ERROR }).first();
  const refused = async () => ((await formError.isVisible()) ? MOBILE_FORMAT_ERROR : null);
  for (let attempt = 1; ; attempt++) {
    const ex = await observeOtpRequest(page, mobile, send, o.requestTimeoutMs, refused);
    if (ex.kind === 'response' && ex.status >= 200 && ex.status < 300) {
      const until = Date.now() + o.outboxTimeoutMs;
      for (;;) {
        const all = outboxCodes(mobile, o.outboxFile);
        if (all.length > before) return all[all.length - 1];
        if (Date.now() > until) {
          throw new Error(`${who} was accepted (HTTP ${ex.status}, attempt ${attempt}) but no new code appeared in the test outbox ${o.outboxFile} within ${o.outboxTimeoutMs / 1000} s.`);
        }
        await page.waitForTimeout(200);
      }
    }
    if (ex.kind === 'response' && ex.status === 429 && errorPart(ex.body).code === 'OTP_RESEND_COOLDOWN') {
      const wait = cooldownWaitMs(ex.body, Date.now(), o.cooldownMarginMs);
      if (Date.now() + wait > deadline) {
        throw new Error(`${who}: still in the resend cooldown after attempt ${attempt} (next request allowed at ${safeText(errorPart(ex.body).details?.resendAfter) || 'unknown'}), beyond the ${o.deadlineMs / 1000} s limit.`);
      }
      await page.waitForTimeout(wait);
      continue;
    }
    if (ex.kind === 'response') {
      const e = errorPart(ex.body);
      throw new Error(`${who} failed (attempt ${attempt}): HTTP ${ex.status} ${safeText(e.code, 60) || '(no error code)'}: ${safeText(e.message) || '(no message)'}${e.requestId ? ` [requestId ${safeText(e.requestId, 40)}]` : ''}. ${await pageState(page)}`);
    }
    if (ex.kind === 'network-failure') throw new Error(`${who} failed (attempt ${attempt}): network failure (${ex.error}). ${await pageState(page)}`);
    if (ex.kind === 'form-refused') {
      throw new Error(`Send OTP for ${mobile} was refused by the login form (attempt ${attempt}): "${ex.message}" — no OTP request was sent (the number never reached the form). ${await pageState(page)}`);
    }
    if (ex.kind === 'no-response') throw new Error(`${who} was sent (attempt ${attempt}) but got no response within ${o.requestTimeoutMs / 1000} s. ${await pageState(page)}`);
    throw new Error(`Send OTP did not send an OTP request for ${mobile} within ${o.requestTimeoutMs / 1000} s (attempt ${attempt}). ${await pageState(page)}`);
  }
}

/**
 * The partner login form carries data-hydrated="true" once React has hydrated it (app/login/page.tsx). Before that, a
 * number typed into the server-rendered field never reaches the form's state: the next render clears it and Send OTP
 * only shows "Enter a 10-digit mobile number" (seen on WebKit in CI).
 */
export const LOGIN_FORM_READY = 'form[data-hydrated="true"]';

/**
 * On the open partner login page: waits until the form is interactive, fills the labelled mobile field and checks the
 * value. Fails clearly if the form never becomes interactive within `readyTimeoutMs`.
 */
export async function fillPartnerMobile(page: Page, mobile: string, readyTimeoutMs = 15_000): Promise<void> {
  const form = page.locator(LOGIN_FORM_READY);
  try {
    await form.waitFor({ state: 'attached', timeout: readyTimeoutMs });
  } catch {
    throw new Error(`The partner login form did not become interactive within ${readyTimeoutMs / 1000} s (no data-hydrated="true" marker), so the mobile number was not entered. ${await pageState(page)}`);
  }
  const field = form.getByLabel('Mobile number');
  await field.fill(mobile);
  await expect(field, 'the mobile number in the login form').toHaveValue(mobile);
}

/**
 * On the open partner login page: enters the mobile number once the form is interactive, clicks Send OTP and returns
 * the new code (see {@link newOtpAfter}).
 */
export async function requestPartnerOtp(page: Page, mobile: string, opts: OtpWaitOptions & { readyTimeoutMs?: number } = {}): Promise<string> {
  await fillPartnerMobile(page, mobile, opts.readyTimeoutMs);
  return newOtpAfter(page, mobile, () => page.locator(LOGIN_FORM_READY).getByRole('button', { name: 'Send OTP' }).click(), opts);
}

/** Partner OTP sign-in from an open page: asks for a code, enters only the new code, and logs in. */
export async function partnerOtpLogin(page: Page, mobile: string): Promise<void> {
  await page.goto('/login');
  const code = await requestPartnerOtp(page, mobile);
  await enterCode(page, code);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/**
 * The authenticator step after a staff password (Admin, MD, CEO, BDM). Waits for the second-factor page. On first-time
 * setup (?setup=1) it waits until the setup key is shown and saves THAT key — the server issues a new key on every
 * setup visit, so a key saved earlier is never used there. Otherwise it uses the saved, already-confirmed key.
 * `secret` is either a file path or an in-memory holder.
 */
export async function staffSecondFactor(page: Page, secret: string | { secret: string }): Promise<void> {
  await page.waitForURL(/\/staff\/second-factor/);
  if (new URL(page.url()).searchParams.get('setup') === '1') {
    const key = page.locator('.secret');
    await expect(key, 'the authenticator setup key').toBeVisible();
    await expect(key).toHaveText(/\S/);
    const shown = ((await key.textContent()) ?? '').trim();
    if (typeof secret === 'string') writeFileSync(secret, shown);
    else secret.secret = shown;
  }
  const current = typeof secret === 'string' ? readFileSync(secret, 'utf8').trim() : secret.secret;
  await enterCode(page, authenticator.generate(current));
  await page.getByRole('button', { name: /log in/i }).click();
  // The step is complete only when the app has accepted the code and left the second-factor page (session cookies set).
  await page.waitForURL((u) => !u.pathname.startsWith('/staff/second-factor'));
}
