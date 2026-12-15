import { defineConfig } from 'vitest/config'

// Trial configuration: the built-in runner's files, run by Vitest in forked Node processes.
export default defineConfig({
  test: {
    environment: 'node',
    pool: 'forks',
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
    setupFiles: ['../tooling/test-placement/vitest-node-setup.mjs'],
  },
})
