'use strict'

// The level each test project counts towards, for every suite coverage measures. A unit-level
// test is what meets a source file's unit-test obligation. See TESTING.md, "What a change ships".

const { matchesGlob } = require('node:path')

const { keptOnNodeTest, projectOf } = require('../test-placement/node-projects.cjs')
const { testKind } = require('../test-placement/test-kind.cjs')

// A project named in neither level is not measured.
const LEVELS = {
  frontend: { unit: ['unit', 'unit-dom', 'component'], other: ['policy', 'feature', 'scripts'] },
  contracts: { unit: ['unit', 'contract'], other: ['policy', 'integration'] },
  'test-kit': { unit: ['unit'], other: ['integration'] },
  'media-decoder': { unit: ['unit'], other: ['policy', 'functional'] },
  'intake-server': { unit: ['unit'], other: ['policy'] },
}

const LEVEL_NAMES = ['unit', 'other']

// The files of each frontend project, as `frontend/vite.config.ts` lists them. That config is
// also the build's, and the image that builds the UI holds no tooling, so it cannot import this.
const FRONTEND_PROJECTS = {
  unit: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.dom.test.ts', 'src/**/*.policy.test.ts'],
  },
  'unit-dom': { include: ['src/**/*.dom.test.ts'], exclude: [] },
  component: { include: ['src/**/*.test.tsx'], exclude: ['src/**/*.feature.test.tsx'] },
  feature: { include: ['src/**/*.feature.test.tsx'], exclude: [] },
  policy: { include: ['src/**/*.policy.test.ts'], exclude: [] },
  scripts: { include: ['scripts/**/*.test.mjs'], exclude: [] },
}

function frontendProject(file) {
  const matches = (glob) => matchesGlob(file, glob)
  for (const [project, { include, exclude }] of Object.entries(FRONTEND_PROJECTS)) {
    if (include.some(matches) && !exclude.some(matches)) {
      return project
    }
  }
  return null
}

/**
 * The project that runs a package-relative test file, or null when nothing runs it. A Node
 * package's file kept on the built-in runner has no project, so it takes its kind's name.
 */
function projectOfTest(name, file) {
  if (name === 'frontend') {
    return frontendProject(file)
  }
  const kept = keptOnNodeTest(name).includes(file)
  return projectOf(name, file) ?? (kept ? testKind(name, file) : null)
}

/** Whether a test file counts towards its package's unit level. */
function isUnitLevelTest(name, file) {
  return LEVELS[name].unit.includes(projectOfTest(name, file))
}

module.exports = { FRONTEND_PROJECTS, LEVELS, LEVEL_NAMES, isUnitLevelTest, projectOfTest }
