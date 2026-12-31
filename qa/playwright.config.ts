import { defineConfig } from '@playwright/test'

const port = process.env.QA_APP_PORT ?? '5174'

/** Browser tests on the test season (run qa/setup.sh first). They reset its data as they go. */
export default defineConfig({
  testDir: 'browser',
  outputDir: 'results/browser',
  // One database, so one test at a time.
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [['list'], ['github'], ['html', { outputFolder: 'results/browser-report', open: 'never' }]]
    : [['list']],
  use: { actionTimeout: 15_000, navigationTimeout: 15_000, baseURL: `http://localhost:${port}`, trace: 'retain-on-failure', timezoneId: 'America/Los_Angeles' },
  webServer: {
    command: 'bash start.sh',
    url: `http://localhost:${port}/health`,
    // One already running may be another branch's, from `npm run qa`.
    reuseExistingServer: false,
    timeout: 90_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
})
