'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { launchProblems } = require('../deployment/tests/dispatch/check-launches.cjs')

const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const IMAGE = 'runner:tsx-comparison'
const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const EGRESS = ['python3', '/opt/guest-tools/guest-egress.py']

function line(fields) {
  return JSON.stringify({ event: 'guest_launch', ...fields }) + '\n'
}
const dispatch = (run) => line({ run_id: run, lane_port: 50001, role: 'dispatch' })
const container = (run, role, name, command, options = ['-d']) =>
  line({ run_id: run, role, name, image: IMAGE, args: ['run', ...options, IMAGE, ...command] })
const egress = (run) => container(run, 'egress', `bench-tool-${run}-egress`, EGRESS)
const worker = (run) =>
  container(run, 'worker', `bench-tool-${run}`, [...NODE, 'dist/guest/tool-worker.mjs'])
const supervisor = (run) =>
  container(
    run,
    'supervisor',
    `bench-tool-${run}-peer`,
    [...NODE, 'dist/guest/guest-main.mjs'],
    ['--rm', '-i'],
  )
/** Docker's start events for a tool run's containers. */
const started = (run, roles = ['egress', 'worker', 'supervisor']) =>
  roles
    .map((role) => ({ egress: '-egress', worker: '', supervisor: '-peer' })[role])
    .map((suffix) => `bench-tool-${run}${suffix}\n`)
    .join('')

test('every started container with its own bundle record passes, whatever the image is called', () => {
  const log = 'guest says hello\n' + dispatch(A) + egress(A) + worker(A) + supervisor(A)
  // A run stopped after its worker: Docker never started its supervisor.
  const stopped = dispatch(B) + egress(B) + worker(B)
  assert.deepEqual(
    launchProblems(
      log + stopped,
      'bench-claude-egress\n' + started(A) + started(B, ['egress', 'worker']),
    ),
    [],
  )
})

test("a supervisor that started without its record fails, though a sibling's was recorded", () => {
  const log =
    dispatch(A) + egress(A) + worker(A) + supervisor(A) + dispatch(B) + egress(B) + worker(B)
  assert.deepEqual(launchProblems(log, started(A) + started(B)), [
    `bench-tool-${B}-peer started without a launch record`,
  ])
})

test("a record under another run's name fails", () => {
  const borrowed = container(A, 'supervisor', `bench-tool-${B}-peer`, [
    ...NODE,
    'dist/guest/guest-main.mjs',
  ])
  const log = dispatch(A) + egress(A) + worker(A) + borrowed
  const problems = launchProblems(log, started(A, ['egress', 'worker']) + `bench-tool-${B}-peer\n`)
  assert.deepEqual(problems, [`bench-tool-${B}-peer is recorded under another run, ${A}`])
})

test('a worker started through tsx, or with NODE_OPTIONS, fails', () => {
  const tsx = container(A, 'worker', `bench-tool-${A}`, [
    'node',
    '--import',
    'tsx',
    'src/agents/shared-vm/tool-worker.ts',
  ])
  const options = container(
    B,
    'worker',
    `bench-tool-${B}`,
    [...NODE, 'dist/guest/tool-worker.mjs'],
    ['-e', 'NODE_OPTIONS=--import=tsx'],
  )
  const log = egress(A) + tsx + supervisor(A) + egress(B) + options + supervisor(B)
  const problems = launchProblems(log, started(A) + started(B))
  assert.equal(problems.length, 2, problems.join('\n'))
  assert.match(problems[0], /\(worker\) ran /)
  assert.match(problems[1], /sets NODE_OPTIONS/)
})

test("the plain route's supervisor is the relay's own record", () => {
  const plain = line({
    run_id: A,
    lane_port: 50001,
    role: 'supervisor',
    name: `bench-turn-${A}`,
    image: IMAGE,
    args: [
      'run',
      '--rm',
      '-i',
      '--name',
      `bench-turn-${A}`,
      IMAGE,
      ...NODE,
      'dist/guest/guest-main.mjs',
    ],
  })
  assert.deepEqual(launchProblems(plain, `bench-turn-${A}\n`), [])
})

test('no guest start at all fails, and an unfinished line in either log is not read', () => {
  const log = egress(A) + worker(A) + supervisor(A)
  assert.deepEqual(launchProblems(log, ''), ['Docker saw no guest container start'])
  assert.deepEqual(
    launchProblems(log + dispatch(B).slice(0, 40), started(A) + `bench-tool-${B}`),
    [],
  )
})
