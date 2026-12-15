import { defineConfig } from 'vitest/config'

// Trial configuration for database tests: two files at a time, as test:files runs them.
export default defineConfig({
  test: {
    environment: 'node',
    pool: 'forks',
    maxWorkers: 2,
    include: [
      'src/operations/effects-activation-main.functional.test.ts',
      'src/header/routes.integration.test.ts',
      'src/capture/capture.integration.test.ts',
      'src/operations/history-identity.service.integration.test.ts',
    ],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    setupFiles: ['../tooling/test-placement/vitest-node-setup.mjs'],
  },
})
