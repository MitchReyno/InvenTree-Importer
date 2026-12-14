'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { launchProblems } = require('../deployment/tests/dispatch/check-launches.cjs')

const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const IMAGE = 'runner:tsx-comparison'
const MARKER = 'bench-witness-end-1'
const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const COMMAND = {
  egress: ['python3', '/opt/guest-tools/guest-egress.py'],
  worker: [...NODE, 'dist/guest/tool-worker.mjs'],
  supervisor: [...NODE, 'dist/guest/guest-main.mjs'],
}
const SUFFIX = { egress: '-egress', worker: '', supervisor: '-peer' }

function line(fields) {
  return JSON.stringify({ event: 'guest_launch', ...fields }) + '\n'
}
const dispatch = (run) => line({ run_id: run, lane_port: 50001, role: 'dispatch' })
/** A record as the launchers write it; `overrides` replaces any field. */
function record(run, role, overrides = {}) {
  const name = overrides.name ?? `bench-tool-${run}${SUFFIX[role]}`
  const command = overrides.command ?? COMMAND[role]
  const options = overrides.options ?? ['-d', '--name', name]
  return line({
    run_id: run,
    role,
    name,
    image: IMAGE,
    args: ['run', ...options, IMAGE, ...command],
    ...overrides.fields,
  })
}
const toolRun = (run) =>
  dispatch(run) + record(run, 'egress') + record(run, 'worker') + record(run, 'supervisor')
/** Docker's start events for a tool run's containers, then the end marker when `end`. */
function started(runs, { roles = ['egress', 'worker', 'supervisor'], end = true } = {}) {
  const names = runs.flatMap((run) => roles.map((role) => `bench-tool-${run}${SUFFIX[role]}`))
  return [...names, ...(end ? [MARKER] : [])].map((name) => name + '\n').join('')
}

test('a plain key guest and its egress each need a matching record', () => {
  const name = 'bench-turn-' + A
  const sidecar = name + '-egress'
  const witness = [sidecar, name, MARKER, ''].join('\n')
  const turn = dispatch(A) + record(A, 'supervisor', { name })
  assert.deepEqual(
    launchProblems(turn + record(A, 'egress', { name: sidecar }), witness, MARKER),
    [],
  )
  assert.deepEqual(launchProblems(turn, witness, MARKER), [
    sidecar + ' started without a launch record',
  ])
})

test('every started container with its own bundle record passes, whatever the image is called', () => {
  // B stopped after its worker: Docker never started its supervisor.
  const log =
    'guest says hello\n' + toolRun(A) + dispatch(B) + record(B, 'egress') + record(B, 'worker')
  const witness =
    'bench-claude-egress\n' +
    started([A], { end: false }) +
    started([B], { roles: ['egress', 'worker'] })
  assert.deepEqual(launchProblems(log, witness, MARKER), [])
})

test("a supervisor that started without its record fails, though a sibling's was recorded", () => {
  const log = toolRun(A) + dispatch(B) + record(B, 'egress') + record(B, 'worker')
  assert.deepEqual(launchProblems(log, started([A, B]), MARKER), [
    `bench-tool-${B}-peer started without a launch record`,
  ])
})

test('a capture that ended before the run did fails, as when the event stream dropped', () => {
  // The stream stopped after A's start events, so B's unrecorded supervisor never appeared.
  const log = toolRun(A) + dispatch(B) + record(B, 'egress') + record(B, 'worker')
  assert.deepEqual(launchProblems(log, started([A], { end: false }), MARKER), [
    `the started log has no end marker ${MARKER}: the capture did not cover the run`,
  ])
})

test('a record whose role, run or name is not the container Docker started fails', () => {
  const peer = `bench-tool-${A}-peer`
  const cases = [
    // The supervisor's container recorded as egress, with the egress command.
    [record(A, 'egress', { name: peer }), `${peer} is recorded as egress of ${A}`],
    // Recorded under another run.
    [record(B, 'supervisor', { name: peer }), `${peer} is recorded as supervisor of ${B}`],
    // A record that starts a different container.
    [
      record(A, 'supervisor', { options: ['--rm', '-i', '--name', 'bench-tool-other'] }),
      `${peer} is not the name its record starts: ["run","--rm","-i","--name","bench-tool-other"]`,
    ],
  ]
  for (const [supervisor, problem] of cases) {
    const log = dispatch(A) + record(A, 'egress') + record(A, 'worker') + supervisor
    assert.deepEqual(launchProblems(log, started([A]), MARKER), [problem])
  }
})

test('a worker started through tsx, or with NODE_OPTIONS, fails', () => {
  const tsx = record(A, 'worker', {
    command: ['node', '--import', 'tsx', 'src/agents/shared-vm/tool-worker.ts'],
  })
  const options = record(B, 'worker', {
    options: ['-d', '--name', `bench-tool-${B}`, '-e', 'NODE_OPTIONS=--import=tsx'],
  })
  const log =
    dispatch(A) +
    record(A, 'egress') +
    tsx +
    record(A, 'supervisor') +
    dispatch(B) +
    record(B, 'egress') +
    options +
    record(B, 'supervisor')
  const problems = launchProblems(log, started([A, B]), MARKER)
  assert.equal(problems.length, 2, problems.join('\n'))
  assert.match(problems[0], /\(worker\) ran /)
  assert.match(problems[1], /sets NODE_OPTIONS/)
})

test('a container that replaces its entrypoint fails, even with the right command after the image', () => {
  for (const option of ['--entrypoint=/bin/true', '--entrypoint']) {
    const extra = option === '--entrypoint' ? [option, '/bin/true'] : [option]
    const egress = record(A, 'egress', {
      options: ['-d', '--name', `bench-tool-${A}-egress`, ...extra],
    })
    const log = dispatch(A) + egress + record(A, 'worker') + record(A, 'supervisor')
    const problems = launchProblems(log, started([A]), MARKER)
    assert.equal(problems.length, 1, problems.join('\n'))
    assert.match(problems[0], /replaces the entrypoint/)
  }
})

test('a container that reads an environment file fails, as it could set NODE_OPTIONS', () => {
  for (const extra of [['--env-file', 'node-options.env'], ['--env-file=node-options.env']]) {
    const supervisor = record(A, 'supervisor', {
      options: ['-d', '--name', `bench-tool-${A}-peer`, ...extra],
    })
    const log = dispatch(A) + record(A, 'egress') + record(A, 'worker') + supervisor
    const problems = launchProblems(log, started([A]), MARKER)
    assert.equal(problems.length, 1, problems.join('\n'))
    assert.match(problems[0], /reads an environment file/)
  }
})

test('an image named like the docker subcommand is found after it', () => {
  const name = `bench-turn-${A}`
  const plain = line({
    run_id: A,
    role: 'supervisor',
    name,
    image: 'run',
    args: ['run', '--rm', '-i', '--name', name, 'run', ...COMMAND.supervisor],
  })
  assert.deepEqual(launchProblems(plain, `${name}\n${MARKER}\n`, MARKER), [])
})

test("the plain route's supervisor is the relay's own record", () => {
  const name = `bench-turn-${A}`
  const plain = line({
    run_id: A,
    lane_port: 50001,
    role: 'supervisor',
    name,
    image: IMAGE,
    args: ['run', '--rm', '-i', '--name', name, IMAGE, ...COMMAND.supervisor],
  })
  assert.deepEqual(launchProblems(plain, `${name}\n${MARKER}\n`, MARKER), [])
})

test('a name started twice, or recorded twice, fails: each start needs its own record', () => {
  const peer = `bench-tool-${A}-peer`
  const twice = started([A], { end: false }) + `${peer}\n${MARKER}\n`
  assert.deepEqual(launchProblems(toolRun(A), twice, MARKER), [
    `${peer} started more than once, and one record can't cover both`,
  ])
  assert.deepEqual(launchProblems(toolRun(A) + record(A, 'supervisor'), started([A]), MARKER), [
    `${peer} has more than one launch record`,
  ])
})

test('no guest start at all fails, and an unfinished line in either log is not read', () => {
  assert.deepEqual(launchProblems(toolRun(A), `${MARKER}\n`, MARKER), [
    'Docker saw no guest container start',
  ])
  const witness = started([A], { end: false }) + `${MARKER}\nbench-tool-${B}`
  assert.deepEqual(launchProblems(toolRun(A) + dispatch(B).slice(0, 40), witness, MARKER), [])
})
