import { randomInt } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// The shop allows ten orders an hour per address. Each project gets its own, new on every run.
const visitor = () => ({ 'x-vercel-forwarded-for': `10.${randomInt(256)}.${randomInt(256)}.1` });

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://localhost:3020', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], extraHTTPHeaders: visitor() } },
    { name: 'phone', use: { ...devices['Pixel 7'], extraHTTPHeaders: visitor() } },
  ],
  webServer: {
    command: 'pnpm start',
    url: 'http://localhost:3020/usd',
    reuseExistingServer: !process.env.CI,
  },
});
