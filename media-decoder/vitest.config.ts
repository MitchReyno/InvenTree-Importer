import { defineConfig } from 'vitest/config'

import coverage from '../tooling/test-coverage/config.cjs'
import projects from '../tooling/test-placement/node-projects.cjs'

export default defineConfig({
  test: {
    projects: projects.vitestProjects('media-decoder'),
    ...projects.reporting(),
    coverage: coverage.coverageConfig('media-decoder'),
  },
})
