import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests (run on GitHub CI with the API, worker and web servers up; OTP test mode writes codes to
 * OTP_TEST_OUTBOX_FILE). Phase 12 (T8 = C): every journey runs on Chromium, WebKit and Firefox at the four approved
 * viewports (TS §43) — 12 projects named "<browser>-<width>x<height>". CI runs each project as its own job with a
 * fresh database. "desktop" / "mobile" remain as local shortcuts.
 */
const BROWSERS = { chromium: devices['Desktop Chrome'], webkit: devices['Desktop Safari'], firefox: devices['Desktop Firefox'] } as const;
export const VIEWPORTS = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 834, height: 1112 },
  { width: 390, height: 844 },
];

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  // On GitHub, failures are also published as annotations (readable without downloading logs).
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }], ['html', { open: 'never', outputFolder: 'playwright-report' }], ...(process.env.GITHUB_ACTIONS ? [['github'] as ['github']] : [])],
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    ...Object.entries(BROWSERS).flatMap(([name, device]) =>
      VIEWPORTS.map((v) => ({ name: `${name}-${v.width}x${v.height}`, use: { ...device, viewport: v, deviceScaleFactor: 1, ...(v.width < 500 ? { hasTouch: true } : {}) } }))),
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
