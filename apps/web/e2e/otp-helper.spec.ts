import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Page, Route, expect, test } from '@playwright/test';
import { cooldownWaitMs, fillPartnerMobile, isOtpRequestFor, newOtpAfter, requestPartnerOtp } from './support/auth';

/**
 * Phase 13 — tests for the browser-test OTP helper itself (test infrastructure; no application server is used).
 * A stub page on a reserved test host sends `POST /api/v1/auth/gp/request-otp` like the real login screen; the stub
 * answers each scenario. The outbox is a temporary file. Codes below are fake and never leave this file.
 */
const HOST = 'http://otp-helper.invalid';
const MOBILE = '9000000099';
const OTHER = '9000000088';
const FAST = { requestTimeoutMs: 2_000, outboxTimeoutMs: 1_500, deadlineMs: 10_000, cooldownMarginMs: 100 };

const STUB = `<!doctype html><html><body><main>
<label for="mobile">Mobile number</label><input id="mobile" value="${MOBILE}">
<span id="err" role="alert"></span>
<button id="send">Send OTP</button><button id="other">Other request</button><button id="nothing">Do nothing</button>
<script>
const post = (path, mobile) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile }) })
  .then(async (r) => { if (!r.ok) document.getElementById('err').textContent = (await r.json()).error.message; })
  .catch(() => { document.getElementById('err').textContent = 'Something went wrong. Try again.'; });
document.getElementById('send').onclick = () => post('/api/v1/auth/gp/request-otp', document.getElementById('mobile').value);
// unrelated traffic the helper must ignore: another address, and the OTP address for ANOTHER mobile
document.getElementById('other').onclick = () => { post('/api/v1/auth/gp/verify-otp', '${MOBILE}'); post('/api/v1/auth/gp/request-otp', '${OTHER}'); };
</script></main></body></html>`;

type Reply = (route: Route) => Promise<void> | void;
const json = (status: number, body: unknown): Reply => (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const apiError = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  json(status, { error: { code, message, requestId: 'req_test', ...(details ? { details } : {}) } });

/** A reply that writes `code` to the outbox (as the API's test-mode delivery does) and answers 200. */
const ok = (outbox: string, code: string): Reply => async (route) => { appendFileSync(outbox, `+91${MOBILE} ${code}\n`); await json(200, { challengeId: 'x' })(route); };

/** Opens the stub page; `replies` answer successive OTP requests for MOBILE (others get 500); `seen` records their times. */
async function stub(page: Page, replies: Reply[]) {
  const seen: number[] = [];
  await page.route(`${HOST}/login`, (r) => r.fulfill({ contentType: 'text/html', body: STUB }));
  await page.route(`${HOST}/api/v1/**`, async (route) => {
    if (!isOtpRequestFor(route.request(), MOBILE)) return json(500, { error: { code: 'INTERNAL_ERROR', message: 'unrelated' } })(route);
    seen.push(Date.now());
    await replies[Math.min(seen.length, replies.length) - 1](route);
  });
  await page.goto(`${HOST}/login`);
  return { seen };
}

const tempOutbox = () => { const f = join(mkdtempSync(join(tmpdir(), 'otp-helper-')), 'outbox.txt'); writeFileSync(f, `+91${MOBILE} 111111\n`); return f; };
const click = (page: Page, id: string) => () => page.locator(`#${id}`).click();

test.describe('Phase 13 — OTP test helper (newOtpAfter)', () => {
  test('pure parts: request matching and cooldown wait', () => {
    const req = (method: string, url: string, body: unknown) => ({ method: () => method, url: () => url, postData: () => (body === undefined ? null : JSON.stringify(body)) });
    expect(isOtpRequestFor(req('POST', `${HOST}/api/v1/auth/gp/request-otp`, { mobile: MOBILE }), MOBILE)).toBe(true);
    expect(isOtpRequestFor(req('POST', `${HOST}/api/v1/growth-partners/register/request-otp`, { mobile: `+91${MOBILE}` }), MOBILE)).toBe(true);
    expect(isOtpRequestFor(req('POST', `${HOST}/api/v1/auth/gp/request-otp`, { mobile: OTHER }), MOBILE)).toBe(false); // another mobile
    expect(isOtpRequestFor(req('POST', `${HOST}/api/v1/auth/gp/verify-otp`, { mobile: MOBILE }), MOBILE)).toBe(false); // another address
    expect(isOtpRequestFor(req('GET', `${HOST}/api/v1/auth/gp/request-otp`, undefined), MOBILE)).toBe(false);
    expect(isOtpRequestFor(req('POST', `${HOST}/api/v1/auth/gp/request-otp-x`, { mobile: MOBILE }), MOBILE)).toBe(false);
    const now = Date.parse('2026-10-10T08:00:00.000Z');
    expect(cooldownWaitMs({ error: { details: { resendAfter: '2026-10-10T08:00:42.000Z' } } }, now, 500)).toBe(42_500);
    expect(cooldownWaitMs({ error: { details: { resendAfter: '2026-10-10T07:59:00.000Z' } } }, now, 500)).toBe(500); // already past
    expect(cooldownWaitMs({ error: {} }, now, 500)).toBe(5_000); // no usable resendAfter
  });

  test('success: returns only the NEW code; unrelated requests on the page are ignored', async ({ page }) => {
    const outbox = tempOutbox();
    const { seen } = await stub(page, [ok(outbox, '222222')]);
    // unrelated traffic in the same send (another address + the OTP address for another mobile, both 500) must not count
    const code = await newOtpAfter(page, MOBILE, async () => { await page.locator('#other').click(); await page.locator('#send').click(); }, { ...FAST, outboxFile: outbox });
    expect(code).toBe('222222');
    expect(seen).toHaveLength(1);
  });

  test('cooldown: waits until the server resendAfter, then asks again (no earlier request)', async ({ page }) => {
    const outbox = tempOutbox();
    let resendAt = 0;
    const { seen } = await stub(page, [
      (route) => { resendAt = Date.now() + 1_500; return apiError(429, 'OTP_RESEND_COOLDOWN', 'Please wait before requesting another code.', { resendAfter: new Date(resendAt).toISOString() })(route); },
      ok(outbox, '333333'),
    ]);
    const code = await newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox });
    expect(code).toBe('333333');
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeGreaterThanOrEqual(resendAt); // the retry respected the server's cooldown
  });

  test('cooldown longer than the limit: fails clearly, without extra requests', async ({ page }) => {
    const outbox = tempOutbox();
    const s = await stub(page, [apiError(429, 'OTP_RESEND_COOLDOWN', 'Please wait before requesting another code.', { resendAfter: new Date(Date.now() + 60_000).toISOString() })]);
    await expect(newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox })).rejects.toThrow(/still in the resend cooldown after attempt 1 .*beyond the 10 s limit/);
    expect(s.seen).toHaveLength(1);
  });

  test('other server error: HTTP status, error code, message, request id and page state', async ({ page }) => {
    const outbox = tempOutbox();
    await stub(page, [apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')]);
    const err = await newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox }).catch((e: Error) => e);
    expect(String(err)).toMatch(/OTP request for 9000000099 failed \(attempt 1\): HTTP 500 INTERNAL_ERROR: Something went wrong\. \[requestId req_test\]/);
    expect(String(err)).toContain(`Page: ${HOST}/login`);
    expect(String(err)).toContain('Visible alerts: "Something went wrong."');
  });

  test('lockout (423) is reported as itself, not as a cooldown', async ({ page }) => {
    const outbox = tempOutbox();
    await stub(page, [apiError(423, 'ACCOUNT_LOCKED', 'Too many attempts. Try again later.')]);
    await expect(newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox })).rejects.toThrow(/HTTP 423 ACCOUNT_LOCKED: Too many attempts\. Try again later\./);
  });

  test('network failure is reported as such', async ({ page }) => {
    const outbox = tempOutbox();
    await stub(page, [(route) => route.abort('connectionrefused')]);
    await expect(newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox })).rejects.toThrow(/failed \(attempt 1\): network failure \(.+\)\. Page: /);
  });

  test('no request sent: says so, with the page address, the field value and visible alerts', async ({ page }) => {
    const outbox = tempOutbox();
    await stub(page, []);
    await page.evaluate(() => { document.getElementById('err')!.textContent = 'Check your connection'; });
    const err = await newOtpAfter(page, MOBILE, click(page, 'nothing'), { ...FAST, outboxFile: outbox }).catch((e: Error) => e);
    expect(String(err)).toMatch(/Send OTP did not send an OTP request for 9000000099 within 2 s \(attempt 1\)\./);
    expect(String(err)).toContain(`Page: ${HOST}/login. Mobile number field: "${MOBILE}". Visible alerts: "Check your connection".`);
  });

  test('request sent but never answered: reported as no response', async ({ page }) => {
    const outbox = tempOutbox();
    await stub(page, [() => new Promise<void>(() => undefined)]); // never fulfilled
    await expect(newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox })).rejects.toThrow(/was sent \(attempt 1\) but got no response within 2 s/);
  });

  test('accepted but no code in the outbox: reported, and no code value appears in the message', async ({ page }) => {
    const outbox = tempOutbox();
    await stub(page, [json(200, { challengeId: 'x' })]);
    const err = await newOtpAfter(page, MOBILE, click(page, 'send'), { ...FAST, outboxFile: outbox }).catch((e: Error) => e);
    expect(String(err)).toMatch(/was accepted \(HTTP 200, attempt 1\) but no new code appeared in the test outbox .* within 1\.5 s/);
    expect(String(err)).not.toMatch(/111111/); // the older code in the outbox is never printed
  });
});

/**
 * A stub of the partner login form that behaves like the real one around hydration: the server HTML has
 * data-hydrated="false"; until "hydration" (after `ms`, or never) typing does not reach the form's state; afterwards
 * Send OTP with an empty state shows "Enter a 10-digit mobile number" and clears the field (as the next React render does).
 */
const HYDRATING = (ms: number | 'never') => `<!doctype html><html><body><main>
<form id="f" data-hydrated="false" novalidate>
<label for="mobile">Mobile number</label><input id="mobile">
<span id="err" role="alert"></span><button type="submit">Send OTP</button>
</form>
<script>
const f = document.getElementById('f'), input = document.getElementById('mobile'), err = document.getElementById('err');
window.typedBeforeReady = false;
const early = () => { window.typedBeforeReady = true; };
input.addEventListener('input', early);
f.addEventListener('submit', (e) => e.preventDefault());
const hydrate = () => {
  input.removeEventListener('input', early);
  let state = '';
  input.addEventListener('input', () => { state = input.value; });
  f.addEventListener('submit', () => {
    if (!/^\\d{10}$/.test(state)) { err.textContent = 'Enter a 10-digit mobile number'; input.value = state; return; }
    err.textContent = '';
    fetch('/api/v1/auth/gp/request-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: state }) });
  });
  f.dataset.hydrated = 'true';
};
${ms === 'never' ? '' : `setTimeout(hydrate, ${ms});`}
</script></main></body></html>`;

async function hydratingLogin(page: Page, ms: number | 'never', reply?: Reply) {
  const seen: number[] = [];
  await page.route(`${HOST}/login`, (r) => r.fulfill({ contentType: 'text/html', body: HYDRATING(ms) }));
  await page.route(`${HOST}/api/v1/**`, async (route) => {
    seen.push(Date.now());
    if (reply) await reply(route); else await json(500, { error: { code: 'INTERNAL_ERROR', message: 'unexpected' } })(route);
  });
  await page.goto(`${HOST}/login`);
  return { seen };
}

test.describe('Phase 13 — partner login waits for the hydrated form (fillPartnerMobile / requestPartnerOtp)', () => {
  test('waits for data-hydrated="true" before typing, then sends the OTP request and returns the new code', async ({ page }) => {
    const outbox = tempOutbox();
    const { seen } = await hydratingLogin(page, 1_200, ok(outbox, '444444'));
    const started = Date.now();
    const code = await requestPartnerOtp(page, MOBILE, { ...FAST, outboxFile: outbox, readyTimeoutMs: 5_000 });
    expect(code).toBe('444444');
    expect(seen).toHaveLength(1);
    expect(seen[0] - started, 'the request came only after the form was ready').toBeGreaterThanOrEqual(1_000);
    expect(await page.evaluate(() => (window as unknown as { typedBeforeReady: boolean }).typedBeforeReady), 'nothing was typed before the form was ready').toBe(false);
  });

  test('a form that never becomes interactive fails clearly, without typing or sending anything', async ({ page }) => {
    const { seen } = await hydratingLogin(page, 'never');
    const err = await fillPartnerMobile(page, MOBILE, 1_000).catch((e: Error) => e);
    expect(String(err)).toMatch(/The partner login form did not become interactive within 1 s \(no data-hydrated="true" marker\), so the mobile number was not entered\./);
    expect(String(err)).toContain(`Page: ${HOST}/login. Mobile number field: "".`);
    expect(await page.evaluate(() => (window as unknown as { typedBeforeReady: boolean }).typedBeforeReady)).toBe(false);
    expect(seen).toHaveLength(0);
  });

  test('typing before hydration (the CI failure): newOtpAfter reports the form refusal at once, not after the request timeout', async ({ page }) => {
    const outbox = tempOutbox();
    const { seen } = await hydratingLogin(page, 600);
    await page.getByLabel('Mobile number').fill(MOBILE); // too early: the value never reaches the form's state
    await page.locator('form[data-hydrated="true"]').waitFor({ state: 'attached' });
    const started = Date.now();
    const err = await newOtpAfter(page, MOBILE, () => page.getByRole('button', { name: 'Send OTP' }).click(), { ...FAST, requestTimeoutMs: 10_000, outboxFile: outbox }).catch((e: Error) => e);
    expect(Date.now() - started, 'failed without waiting for the 10 s request timeout').toBeLessThan(3_000);
    expect(String(err)).toMatch(/Send OTP for 9000000099 was refused by the login form \(attempt 1\): "Enter a 10-digit mobile number" — no OTP request was sent/);
    expect(String(err)).toContain(`Mobile number field: "". Visible alerts: "Enter a 10-digit mobile number".`);
    expect(seen).toHaveLength(0);
  });
});
