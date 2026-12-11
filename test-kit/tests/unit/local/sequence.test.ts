import assert from 'node:assert/strict'
import test from 'node:test'

import { check, fc, REPLAY_VARIABLE } from '../../../src/sequence.ts'

const below = (limit: number) =>
  fc.property(fc.integer({ min: 0, max: 1000 }), (value) => value < limit)

function replayOf(message: string) {
  const line = message.split('\n').find((text) => text.startsWith('replay: '))
  assert.ok(line, message)
  return line.slice(`replay: ${REPLAY_VARIABLE}='`.length, -1)
}

test('check runs the profile count and passes a property that holds', async () => {
  let runs = 0
  const executed = await check(
    'intake/continuation',
    'holds',
    fc.property(fc.nat(), () => {
      runs += 1
      return true
    }),
    { TEST_PROFILE: 'quick' },
  )
  assert.equal(runs, 5)
  assert.match(String(executed), /"variant":"holds","profile":"quick","count":1,"tuples":"-?\d+@5"/)
})

test('a failure names the shrunk case and a replay that reruns only it', async () => {
  const failed = await check('intake/turn-error', 'fails', below(500), { TEST_PROFILE: 'ci' }).then(
    () => assert.fail('a property that fails passed'),
    (error: Error) => error.message,
  )
  assert.match(failed, /^sequence_failed: intake\/turn-error after \d+ runs, shrunk \d+ times\n/)
  assert.match(failed, /\ncounterexample: \[500\]\n/)

  let replayed = 0
  const counting = fc.property(fc.integer({ min: 0, max: 1000 }), (value) => {
    replayed += 1
    return value < 500
  })
  await assert.rejects(
    check('intake/turn-error', 'fails', counting, { [REPLAY_VARIABLE]: replayOf(failed) }),
    {
      message: /counterexample: \[500\]/,
    },
  )
  assert.equal(replayed, 1)
})

test('a malformed replay fails instead of running a fresh search', async () => {
  await assert.rejects(
    check('intake/turn-error', 'x', below(10), { [REPLAY_VARIABLE]: '{"seed":"1"}' }),
    {
      message: 'sequence_replay_invalid: SEQUENCE_REPLAY needs a numeric seed and a path',
    },
  )
})

test('a shrink that runs out of time still reports a case its replay reproduces', async () => {
  const tape = fc.array(fc.nat(), { minLength: 50, maxLength: 200, size: 'max' })
  const slow = fc.asyncProperty(tape, async (values) => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    return values.length < 40
  })
  const failed = await check(
    'intake/turn-error',
    'slow',
    slow,
    { TEST_PROFILE: 'quick' },
    {
      shrinkLimitMs: 20,
    },
  ).then(
    () => assert.fail('a property that fails passed'),
    (error: Error) => error.message,
  )
  assert.match(failed, /, stopped at the shrink time limit\n/)
  await assert.rejects(
    check('intake/turn-error', 'slow', slow, { [REPLAY_VARIABLE]: replayOf(failed) }),
    { message: /^sequence_failed: intake\/turn-error after 1 runs/ },
  )
})
