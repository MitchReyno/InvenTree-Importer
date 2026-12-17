import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

import projects from '../tooling/test-placement/node-projects.cjs'

const packageRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  test: {
    projects: projects.vitestProjects('media-decoder'),
    ...projects.reporting(),
    // Used only when a run asks for coverage. A file no test loads is left out, not counted.
    coverage: {
      provider: 'v8',
      exclude: ['tests/**', 'src/**/*.test.ts'],
      reporter: ['lcovonly'],
      reportsDirectory: join(packageRoot, '../coverage/media-decoder'),
      reportOnFailure: true,
    },
  },
})
