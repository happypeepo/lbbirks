import {defineConfig, devices} from '@playwright/test'
const baseURL = 'http://127.0.0.1:4173'
export default defineConfig({
  testDir: './tests/e2e',
  webServer: {command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort', url:baseURL},
  use: {baseURL, trace:'retain-on-failure'},
  projects: [
    {name:'desktop', use:devices['Desktop Chrome']},
    {name:'touch', use:devices['Pixel 5']},
    {name:'webkit', use:devices['iPhone 13']}
  ]
})
