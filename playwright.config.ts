import { defineConfig, devices } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './tests/e2e',
  webServer: [
    {
      command: 'npm run server',
      url: 'http://127.0.0.1:3001/health',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
      url: baseURL,
      reuseExistingServer: !process.env.CI,
    },
  ],
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: devices['Desktop Chrome'] },
    { name: 'touch', use: devices['Pixel 5'] },
    // Multiple simultaneous WebKit matches compete for model warmup and miss real round deadlines.
    { name: 'webkit', workers: 1, use: devices['iPhone 13'] },
  ],
})
