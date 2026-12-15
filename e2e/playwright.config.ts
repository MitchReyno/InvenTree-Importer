import { fileURLToPath } from 'node:url'

import { defineConfig, devices } from '@playwright/test'

import { appPort, readyPort } from './support/ports.ts'

// One fixture server per run, started fresh on reserved ports; see README.md.
export default defineConfig({
  testDir: fileURLToPath(new URL('./journeys/', import.meta.url)),
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${appPort}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // `exec` replaces the shell Playwright starts it with, so the fixture's parent is Playwright.
    command: 'exec node --import tsx tests/fixtures/e2e-server.ts',
    cwd: fileURLToPath(new URL('../intake-server/', import.meta.url)),
    // Ready only when this run's own fixture says so: a URL could be answered by another run's.
    wait: { stdout: /^e2e fixture: ready at /m },
    reuseExistingServer: false,
    timeout: 180_000,
    // The fixture reaps its children and drops its database well inside this.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 60_000 },
    // The runner starts the fixture; the config is read in the runner before it does.
    env: {
      E2E_APP_PORT: String(appPort),
      E2E_READY_PORT: String(readyPort),
      E2E_PARENT_PID: String(process.pid),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
