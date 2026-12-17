import { assert } from '@invimport/test-kit/assert'
import { expect, test } from 'vitest'

import { check, fc, REPLAY_VARIABLE } from '../../../src/sequence.ts'

const INTEGER: [fc.Arbitrary<number>] = [fc.integer({ min: 0, max: 1000 })]

function replayOf(message: string) {
  const line = message.split('\n').find((text) => text.startsWith('replay: '))
  assert.ok(line, message)
  return line.slice(`replay: ${REPLAY_VARIABLE}='`.length, -1)
}

async function failure(run: Promise<unknown>) {
  return run.then(
    () => assert.fail('a property that fails passed'),
    (error: Error) => error.message,
  )
}

test('check runs the profile count and passes a property that holds', async () => {
  let runs = 0
  const executed = await check(
    'intake/continuation',
    'holds',
    [fc.nat()],
    () => {
      runs += 1
      return true
    },
    { TEST_PROFILE: 'quick' },
  )
  assert.strictEqual(runs, 5)
  assert.match(String(executed), /"variant":"holds","profile":"quick","count":1,"tuples":"-?\d+@5"/)
})

test('a failure names the shrunk case and a replay that reruns only it', async () => {
  const failed = await failure(
    check('intake/turn-error', 'fails', INTEGER, (value) => value < 500, { TEST_PROFILE: 'ci' }),
  )
  assert.match(
    failed,
    /^sequence_failed: intake\/turn-error \(fails\) after \d+ runs, shrunk \d+ times\n/,
  )
  assert.match(failed, /\ncounterexample: \[500\]\n/)

  const seen: number[] = []
  await expect(
    check(
      'intake/turn-error',
      'fails',
      INTEGER,
      (value) => {
        seen.push(value)
        return value < 500
      },
      { [REPLAY_VARIABLE]: replayOf(failed) },
    ),
  ).rejects.toMatchObject({ message: expect.stringMatching(/counterexample: \[500\]/) })
  assert.deepEqual(seen, [500])
})

test('a replay runs only its case, even once that case passes', async () => {
  const failed = await failure(
    check('intake/turn-error', 'fixed', INTEGER, (value) => value < 500, { TEST_PROFILE: 'ci' }),
  )
  const unshrunk = JSON.parse(replayOf(failed)) as { path: string }
  for (const path of [unshrunk.path, unshrunk.path.split(':')[0]!]) {
    const replay = JSON.stringify({ ...JSON.parse(replayOf(failed)), path })
    let runs = 0
    const executed = await check(
      'intake/turn-error',
      'fixed',
      INTEGER,
      () => {
        runs += 1
        return true
      },
      { [REPLAY_VARIABLE]: replay },
    )
    assert.strictEqual(runs, 1, `path ${path}`)
    assert.match(String(executed), /"count":1,"tuples":"-?\d+@1"/)
  }
})

test('a replay whose path names no case fails instead of passing', async () => {
  const failed = await failure(
    check('intake/turn-error', 'gone', INTEGER, (value) => value < 500, { TEST_PROFILE: 'ci' }),
  )
  const replay = JSON.parse(replayOf(failed)) as { path: string }
  let runs = 0
  await expect(
    check(
      'intake/turn-error',
      'gone',
      INTEGER,
      () => {
        runs += 1
        return true
      },
      { [REPLAY_VARIABLE]: JSON.stringify({ ...replay, path: `${replay.path}:99999999` }) },
    ),
  ).rejects.toMatchObject({
    message: expect.stringMatching(
      /^sequence_replay_unresolved: intake\/turn-error \(gone\) has no case at path /,
    ),
  })
  assert.strictEqual(runs, 0)
})

test('a replay for another harness or variant leaves this check to search as usual', async () => {
  const failed = await failure(
    check('intake/turn-error', 'one', INTEGER, (value) => value < 500, { TEST_PROFILE: 'ci' }),
  )
  for (const [harness, variant] of [
    ['intake/turn-error', 'two'],
    ['intake/continuation', 'one'],
  ] as const) {
    let runs = 0
    await check(
      harness,
      variant,
      INTEGER,
      () => {
        runs += 1
        return true
      },
      { TEST_PROFILE: 'quick', [REPLAY_VARIABLE]: replayOf(failed) },
    )
    assert.ok(runs >= 5, `${harness} ${variant} ran ${runs}`)
  }
})

test('a malformed replay fails instead of running a fresh search', async () => {
  await expect(
    check('intake/turn-error', 'x', INTEGER, (value) => value < 10, {
      [REPLAY_VARIABLE]: '{"seed":1,"path":"0"}',
    }),
  ).rejects.toMatchObject({
    message:
      'sequence_replay_invalid: SEQUENCE_REPLAY needs a harness, a variant, a numeric seed and a path',
  })
})

test('a shrink that runs out of time still reports a case its replay reproduces', async () => {
  const tape: [fc.Arbitrary<number[]>] = [
    fc.array(fc.nat(), { minLength: 50, maxLength: 200, size: 'max' }),
  ]
  const slow = async (values: number[]) => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    return values.length < 40
  }
  const failed = await failure(
    check(
      'intake/turn-error',
      'slow',
      tape,
      slow,
      { TEST_PROFILE: 'quick' },
      { shrinkLimitMs: 20 },
    ),
  )
  assert.match(failed, /, stopped at the shrink time limit\n/)
  await expect(
    check('intake/turn-error', 'slow', tape, slow, { [REPLAY_VARIABLE]: replayOf(failed) }),
  ).rejects.toMatchObject({
    message: expect.stringMatching(/^sequence_failed: intake\/turn-error \(slow\) after 1 runs/),
  })
})

test('a shrink limit reached before the failure reproduces reports the original case and joins its attempt', async () => {
  let active = 0
  const slow = async (value: number) => {
    active += 1
    try {
      await new Promise((resolve) => setTimeout(resolve, 50))
      return value < 500
    } finally {
      active -= 1
    }
  }
  const failed = await failure(
    check('intake/turn-error', 'late', INTEGER, slow, { TEST_PROFILE: 'ci' }, { shrinkLimitMs: 1 }),
  )
  assert.strictEqual(active, 0)
  assert.strictEqual((JSON.parse(replayOf(failed)) as { path: unknown }).path === null, false)
  await expect(
    check('intake/turn-error', 'late', INTEGER, slow, { [REPLAY_VARIABLE]: replayOf(failed) }),
  ).rejects.toMatchObject({
    message: expect.stringMatching(/^sequence_failed: intake\/turn-error \(late\) after 1 runs/),
  })
})
