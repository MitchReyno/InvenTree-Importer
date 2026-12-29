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

// A command that runs tests, against one that prepares or reports on a run.
const RUNS_TESTS =
  /\bpytest\b|\btest:[\w-]+|intake-server run "\$TIER_SCRIPT"|vitest-projects\.cjs|e2e\/scripts\/ci\.cjs|check:request-targets/

test('every step that runs tests has one hang limit, and its job a longer one', () => {
  const testJobs = []
  for (const file of ['test.yml', 'intake-tests.yml']) {
    for (const [id, job] of Object.entries(jobsOf(file))) {
      const steps = job.steps.filter((step) => RUNS_TESTS.test(step.run ?? ''))
      for (const step of steps) {
        assert.equal(step['timeout-minutes'], STEP_MINUTES, `${file} ${id}: ${step.name}`)
      }
      const minutes = steps.length > 0 ? JOB_MINUTES : OTHER_JOB_MINUTES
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
    'e2e',
    'unit',
    'policy',
    'integration',
    'functional',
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
  assert.match(read('frontend/vite.config.ts'), /testTimeout: 120_000,\n {4}hookTimeout: 120_000,/)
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
  for (const file of [
    'test.yml',
    'intake-tests.yml',
    'deep.yml',
    'lint.yml',
    'tier-baseline.yml',
  ]) {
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
        if (step.run.includes('--collection')) {
          // Its list is written even when an earlier step failed, or the timings would lack it.
          const earlier = job.steps.slice(0, job.steps.indexOf(step))
          const list = earlier.find(({ run }) => run?.includes('node-collection.cjs --write'))
          assert.equal(list?.if, '${{ !cancelled() }}', id)
        }
        // The report knows a job by the artifact its timings name.
        const [, artifact] = step.run.match(/--artifact (\S+)/)
        assert.ok(
          job.steps.some((other) => other.with?.name === artifact),
          `${id}: ${artifact}`,
        )
      }
    }
  }
})
