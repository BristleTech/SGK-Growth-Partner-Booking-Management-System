import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests for the Phase 2 login screens. They need the API and web servers running
 * (see .github/workflows/ci.yml, job "e2e") with OTP test mode writing codes to OTP_TEST_OUTBOX_FILE.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
