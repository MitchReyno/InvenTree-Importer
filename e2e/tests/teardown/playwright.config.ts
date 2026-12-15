import { fileURLToPath } from 'node:url'

import base from '../../playwright.config.ts'

// The teardown test's runs: the real fixture with one trivial journey that passes or fails.
export default {
  ...base,
  testDir: fileURLToPath(new URL('./journeys/', import.meta.url)),
  outputDir: fileURLToPath(new URL('../../test-results/teardown/', import.meta.url)),
  reporter: 'line',
  webServer: {
    ...base.webServer,
    // A shorter shutdown timeout, for the case whose fixture never exits.
    gracefulShutdown: { signal: 'SIGTERM', timeout: Number(process.env.E2E_SHUTDOWN_MS ?? 60_000) },
  },
}
