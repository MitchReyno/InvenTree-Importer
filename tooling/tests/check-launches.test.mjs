import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchProblems } from '../deployment/tests/dispatch/check-launches.mjs'

const RUN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const BUNDLE = ['node', '--no-experimental-strip-types', '--enable-source-maps']

function record(role, args) {
  return JSON.stringify({ event: 'guest_launch', run_id: RUN, role, args }) + '\n'
}

const worker = record('worker', [
  'run',
  '-d',
  'runner:test',
  ...BUNDLE,
  'dist/guest/tool-worker.mjs',
])
const supervisor = record('supervisor', [
  'run',
  '--rm',
  '-i',
  'runner:test',
  ...BUNDLE,
  'dist/guest/guest-main.mjs',
])

test('bundle launches pass, around dispatch, egress and other lines', () => {
  const log =
    'guest says hello\n' +
    JSON.stringify({ event: 'guest_launch', run_id: RUN, role: 'dispatch', lane_port: 50001 }) +
    '\n' +
    record('egress', ['run', '-d', 'runner:test', 'python3', '/opt/guest-tools/guest-egress.py']) +
    worker +
    supervisor
  assert.deepEqual(launchProblems(log, ['supervisor', 'worker']), [])
})

test('a worker started through tsx fails', () => {
  const log =
    record('worker', [
      'run',
      '-d',
      'runner:test',
      'node',
      '--import',
      'tsx',
      'src/agents/shared-vm/tool-worker.ts',
    ]) + supervisor
  const problems = launchProblems(log, ['supervisor', 'worker'])
  assert.equal(problems.length, 1)
  assert.match(problems[0], /worker ran /)
})

test('a role that was never recorded fails, as from a launcher that writes no records', () => {
  assert.deepEqual(launchProblems(supervisor, ['supervisor', 'worker']), [
    'no worker launch recorded',
  ])
})

test('a record still being written is not read', () => {
  const log = supervisor + worker.slice(0, 40)
  assert.deepEqual(launchProblems(log, ['supervisor']), [])
})
