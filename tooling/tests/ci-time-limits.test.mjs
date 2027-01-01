import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { parse } = require('yaml')
const { vitestProjects } = require('../test-placement/node-projects.cjs')

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const jobsOf = (file) => parse(read(`.github/workflows/${file}`), { merge: true }).jobs

const STEP_MINUTES = 20
const JOB_MINUTES = 30
const OTHER_JOB_MINUTES = 10
const CASE_MS = 120_000
// Jobs that do deep work past the common limits, as step and job minutes.
const DEEP_JOBS = {
  unit: ['${{ inputs.deep && 30 || 20 }}', '${{ inputs.deep && 40 || 30 }}'],
  'frontend-component': ['${{ inputs.deep && 30 || 20 }}', '${{ inputs.deep && 40 || 30 }}'],
  'contracts-deep': [40, 50],
  'integration-deep': [50, 60],
  'functional-deep': [50, 60],
}

// A command that runs tests, against one that prepares or reports on a run.
const RUNS_TESTS =
  /\bpytest\b|\btest:[\w-]+|intake-server run "\$TIER_SCRIPT"|vitest-projects\.cjs|e2e\/scripts\/ci\.cjs|check:request-targets|run-test-files\.cjs/

test('every step that runs tests has one hang limit, and its job a longer one', () => {
  const testJobs = []
  for (const file of ['test.yml', 'intake-tests.yml']) {
    for (const [id, job] of Object.entries(jobsOf(file))) {
      const steps = job.steps.filter((step) => RUNS_TESTS.test(step.run ?? ''))
      const [stepMinutes, jobMinutes] = DEEP_JOBS[id] ?? [STEP_MINUTES, JOB_MINUTES]
      for (const step of steps) {
        assert.equal(step['timeout-minutes'], stepMinutes, `${file} ${id}: ${step.name}`)
      }
      const minutes = steps.length > 0 ? jobMinutes : OTHER_JOB_MINUTES
      assert.equal(job['timeout-minutes'], minutes, `${file} ${id}`)
      if (steps.length > 0) {
        testJobs.push(id)
      }
    }
  }
  assert.deepEqual(testJobs, [
    'backend',
    'workflow-sync',
    'frontend-other',
    'frontend-component',
    'intake-packages',
    'contracts-deep',
    'e2e',
    'unit',
    'policy',
    'integration',
    'functional',
    'integration-deep',
    'functional-deep',
  ])
})

test('one case has the same hang limit in every kind of test, and the deep one ends inside its step', () => {
  for (const name of ['contracts', 'media-decoder', 'test-kit', 'intake-server']) {
    for (const { test: project } of vitestProjects(name)) {
      if (project.name === 'deep') {
        assert.ok(project.testTimeout < STEP_MINUTES * 60_000)
        continue
      }
      assert.deepEqual([project.testTimeout, project.hookTimeout], [CASE_MS, CASE_MS], project.name)
    }
  }
  assert.match(
    read('frontend/vite.config.ts'),
    /testTimeout: process\.env\.TEST_PROFILE === 'deep' \? 300_000 : 120_000,\n {4}hookTimeout: 120_000,/,
  )
  assert.match(read('e2e/playwright.config.ts'), /^ {2}timeout: 120_000,$/m)
  for (const [
    ,
    milliseconds,
  ] of `${read('intake-server/package.json')}${read('test-kit/package.json')}`.matchAll(
    /--test-timeout=(\d+)/g,
  )) {
    assert.equal(Number(milliseconds), CASE_MS)
  }
})

test('budgets are judged in the Test speed job alone, which waits for every test job', () => {
  for (const file of ['test.yml', 'intake-tests.yml', 'lint.yml', 'tier-baseline.yml']) {
    assert.doesNotMatch(read(`.github/workflows/${file}`), /test-budgets\/report\.cjs/, file)
  }
  const { 'test-speed': speed } = jobsOf('ci.yml')
  assert.deepEqual(speed.needs, ['changes', 'test', 'intake-tests'])
  assert.match(speed.if, /!cancelled\(\)/)
  assert.match(speed.steps.at(-1).run, /^node tooling\/test-budgets\/report\.cjs /)

  // Only the collected-files check may fail a test job through its timings.
  for (const file of ['test.yml', 'intake-tests.yml']) {
    for (const [id, job] of Object.entries(jobsOf(file))) {
      for (const step of job.steps.filter(({ run }) => run?.includes('timings.cjs'))) {
        assert.equal(step.if, '${{ !cancelled() }}', id)
        assert.equal(step['continue-on-error'] ?? false, !step.run.includes('--collection'), id)
        // The report knows a job by the artifact its timings name.
        const [, artifact] = step.run.match(/--artifact ((?:\$\{\{.*?\}\}|\S)+)/)
        assert.ok(
          job.steps.some((other) => other.with?.name === artifact),
          `${id}: ${artifact}`,
        )
      }
    }
  }
})
