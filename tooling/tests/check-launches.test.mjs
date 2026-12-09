import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchProblems } from '../deployment/tests/dispatch/check-launches.mjs'

const A = '0f8fad5b-d9cb-469f-a165-70867728950e'
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const IMAGE = 'runner:tsx-comparison'
const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']

function line(fields) {
  return JSON.stringify({ event: 'guest_launch', ...fields }) + '\n'
}
const dispatch = (run) => line({ run_id: run, lane_port: 50001, role: 'dispatch' })
const container = (run, role, command, options = ['-d']) =>
  line({
    run_id: run,
    role,
    name: `bench-tool-${run}`,
    image: IMAGE,
    args: ['run', ...options, IMAGE, ...command],
  })
const egress = (run) => container(run, 'egress', ['python3', '/opt/guest-tools/guest-egress.py'])
const worker = (run) => container(run, 'worker', [...NODE, 'dist/guest/tool-worker.mjs'])
const supervisor = (run) =>
  container(run, 'supervisor', [...NODE, 'dist/guest/guest-main.mjs'], ['--rm', '-i'])

test('a full tool run and one stopped after its worker pass, whatever the image is called', () => {
  const log =
    'guest says hello\n' +
    dispatch(A) +
    egress(A) +
    worker(A) +
    supervisor(A) +
    dispatch(B) +
    egress(B) +
    worker(B)
  assert.deepEqual(launchProblems(log), [])
})

test("roles split across two runs fail: one run's records don't prove another's", () => {
  const log = dispatch(A) + egress(A) + worker(A) + dispatch(B) + egress(B) + supervisor(B)
  const problems = launchProblems(log)
  assert.ok(
    problems.some((problem) => problem.startsWith(`${B} (tool route)`)),
    problems.join('\n'),
  )
  assert.ok(problems.includes('no run started all of its containers'), problems.join('\n'))
})

test('a run with no container records fails, as from a launcher that writes none', () => {
  const log = dispatch(A) + egress(A) + worker(A) + supervisor(A) + dispatch(B)
  assert.deepEqual(launchProblems(log), [`${B} (tool route) recorded []`])
})

test('a worker started through tsx, or with NODE_OPTIONS, fails', () => {
  const tsx = container(A, 'worker', [
    'node',
    '--import',
    'tsx',
    'src/agents/shared-vm/tool-worker.ts',
  ])
  const options = container(
    B,
    'worker',
    [...NODE, 'dist/guest/tool-worker.mjs'],
    ['-e', 'NODE_OPTIONS=--import=tsx'],
  )
  const log =
    dispatch(A) +
    egress(A) +
    tsx +
    supervisor(A) +
    dispatch(B) +
    egress(B) +
    options +
    supervisor(B)
  const problems = launchProblems(log)
  assert.equal(problems.length, 2, problems.join('\n'))
  assert.match(problems[0], /worker ran /)
  assert.match(problems[1], /worker sets NODE_OPTIONS/)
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
  assert.deepEqual(launchProblems(plain), [])
})

test('a record still being written is not read', () => {
  const log = dispatch(A) + egress(A) + worker(A) + supervisor(A) + dispatch(B).slice(0, 40)
  assert.deepEqual(launchProblems(log), [])
})
