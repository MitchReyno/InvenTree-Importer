import { defineConfig } from 'vitest/config'

import coverage from '../tooling/test-coverage/config.cjs'
import projects from '../tooling/test-placement/node-projects.cjs'

export default defineConfig({
  test: {
    projects: projects.vitestProjects('intake-server'),
    ...projects.reporting(),
    coverage: coverage.coverageConfig('intake-server'),
  },
})
