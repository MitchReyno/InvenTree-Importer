import { createHash } from 'node:crypto'
import { assert } from '@invimport/test-kit/assert'
import { expect, test } from 'vitest'

import {
  compactTuples,
  executedTable,
  executedTuples,
  parseExecuted,
} from '../../../src/executed.ts'
import { deferred, sha256Hex } from '../../../src/helpers.ts'

test('sha256Hex hashes bytes and UTF-8 text to the published digests', () => {
  // FIPS 180-2 vector, and the empty input.
  assert.strictEqual(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
  assert.strictEqual(
    sha256Hex(new Uint8Array()),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  )
  assert.strictEqual(sha256Hex(Buffer.from('abc')), sha256Hex('abc'))
  // é as UTF-8 (c3 a9), not Latin-1.
  assert.strictEqual(sha256Hex('é'), sha256Hex(Uint8Array.of(0xc3, 0xa9)))
  assert.notStrictEqual(sha256Hex('é'), sha256Hex(Uint8Array.of(0xe9)))
})

test('deferred settles only when told, either way', async () => {
  const value = deferred<number>()
  let settled = false
  void value.promise.then(() => {
    settled = true
  })
  await Promise.resolve()
  assert.strictEqual(settled, false)
  value.resolve(7)
  assert.strictEqual(await value.promise, 7)

  const failure = deferred()
  failure.reject(new Error('refused'))
  await expect(failure.promise).rejects.toMatchObject({ message: 'refused' })
})

test('executed tuples compact to runs of seeds with their step count, in order', () => {
  assert.strictEqual(
    compactTuples([
      { seed: 1, steps: 8 },
      { seed: 2, steps: 8 },
      { seed: 3, steps: 8 },
      { seed: 4732, steps: 16 },
      { seed: 5, steps: 8 },
      { seed: 6, steps: 16 },
    ]),
    '1-3@8,4732@16,5@8,6@16',
  )
  assert.strictEqual(compactTuples([]), '')
})

test('a harness reports its variant, profile, count and tuples on one line', () => {
  const previous = process.env.TEST_PROFILE
  process.env.TEST_PROFILE = 'ci'
  try {
    const executed = executedTuples('intake/synthetic-lead', 'mode6')
    executed.add(1, 8)
    executed.add(2, 8)
    assert.strictEqual(
      executed.line(),
      'test-kit executed {"harness":"intake/synthetic-lead","variant":"mode6","profile":"ci","count":2,"tuples":"1-2@8"}',
    )
  } finally {
    if (previous === undefined) {
      delete process.env.TEST_PROFILE
    } else {
      process.env.TEST_PROFILE = previous
    }
  }
})

test('executed lines are found in a log and tabled for a summary', () => {
  const line = executedTuples('intake/turn-error', 'default', { TEST_PROFILE: 'ci' })
    .add(1, 8)
    .add(2, 8)
    .line()
  const parsed = parseExecuted(`noise\n  ✔ passed\nℹ ${line}\nmore noise\n`)
  assert.deepEqual(parsed, [
    { harness: 'intake/turn-error', variant: 'default', profile: 'ci', count: 2, tuples: '1-2@8' },
  ])
  const digest = createHash('sha256').update('1-2@8').digest('hex')
  assert.strictEqual(
    executedTable(parsed),
    '| Harness | Variant | Profile | Count | Tuples | SHA-256 of the tuples |\n' +
      '| --- | --- | --- | --- | --- | --- |\n' +
      `| intake/turn-error | default | ci | 2 | \`1-2@8\` | \`${digest}\` |\n`,
  )
  assert.strictEqual(executedTable([]), 'No executed lines found.\n')
})

test('a long tuple list is cut between tuples, keeps its last tuple and is digested whole', () => {
  const recorder = executedTuples('intake/turn-error', 'default', { TEST_PROFILE: 'deep' })
  for (let seed = 1; seed <= 400; seed += 2) {
    recorder.add(seed, 8)
  }
  const [parsed] = parseExecuted(recorder.line())
  const row = executedTable([parsed!]).split('\n')[2]!
  const [, cell, digest] = /`([^`]*)` \| `([0-9a-f]{64})`/.exec(row)!
  assert.match(cell!, /^1@8,3@8,(\d+@8,)*…,399@8$/)
  assert.ok(cell!.length < 140, cell)
  assert.strictEqual(digest, createHash('sha256').update(parsed!.tuples).digest('hex'))
})
