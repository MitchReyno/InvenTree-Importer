import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

import inventory from '../tooling/test-obligations/inventory.cjs'
import projects from '../tooling/test-placement/node-projects.cjs'

const packageRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  test: {
    projects: projects.vitestProjects('contracts'),
    ...projects.reporting(),
    // Used only by `pnpm coverage`. Every source file counts, including those no test loads.
    coverage: {
      provider: 'v8',
      ...inventory.coverageGlobs('contracts'),
      reporter: ['lcovonly'],
      reportsDirectory: join(packageRoot, '../coverage/contracts'),
      reportOnFailure: true,
    },
  },
})
