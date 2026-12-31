import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://localhost:3020', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: devices['Desktop Chrome'] },
    { name: 'phone', use: devices['Pixel 7'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'iphone', use: devices['iPhone 15'] },
  ],
  webServer: {
    command: 'pnpm start',
    url: 'http://localhost:3020/usd',
    reuseExistingServer: !process.env.CI,
  },
});
