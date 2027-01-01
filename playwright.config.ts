import { defineConfig, devices } from '@playwright/test'

// Give each worktree its own PORT and WEB_PORT, or a run reuses another checkout's servers.
const webPort = process.env.WEB_PORT ?? 4173
const baseURL = `http://127.0.0.1:${webPort}`

export default defineConfig({
  testDir: './tests/e2e',
  webServer: [
    {
      command: 'npm run server',
      url: `http://127.0.0.1:${process.env.PORT ?? 3001}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${webPort} --strictPort`,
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
