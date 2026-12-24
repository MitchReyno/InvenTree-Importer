import { assert, describe, test, vi } from 'vitest'
import { sha256Hex } from './helpers.ts'
import {
  compactTuples,
  EXECUTED_PREFIX,
  executedTable,
  executedTuples,
  parseExecuted,
} from './executed.ts'

const ENV = { TEST_PROFILE: 'ci' }

describe('executed', () => {
  test('consecutive seeds of one step count are joined, in the order they ran', () => {
    const tuples = (steps: number, ...seeds: number[]) => seeds.map((seed) => ({ seed, steps }))

    assert.strictEqual(compactTuples([]), '')
    assert.strictEqual(compactTuples(tuples(8, 1, 2, 3)), '1-3@8')
    assert.strictEqual(compactTuples([...tuples(8, 1, 2), ...tuples(9, 3)]), '1-2@8,3@9')
    assert.strictEqual(compactTuples(tuples(8, 3, 2, 2, 5)), '3@8,2@8,2@8,5@8')
  })

  test('a run’s line is read back from a log, whatever a reporter puts before it', () => {
    const recorder = executedTuples('intake/turn-error', 'two lots', ENV).add(1, 8).add(2, 8)
    const executed = {
      harness: 'intake/turn-error',
      variant: 'two lots',
      profile: 'ci',
      count: 2,
      tuples: '1-2@8',
    }

    assert.isTrue(recorder.line().startsWith(EXECUTED_PREFIX))
    assert.deepEqual(
      parseExecuted(`noise\n   | ${recorder.line()}\nmore noise\n${recorder.line()}`),
      [executed, executed],
    )
    assert.deepEqual(parseExecuted('noise'), [])
  })

  test('reporting prints the line and returns it', (t) => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    t.onTestFinished(() => write.mockRestore())
    const recorder = executedTuples('intake/turn-error', 'two lots', ENV).add(1, 8)

    const line = recorder.report()

    assert.deepEqual(write.mock.calls, [[`${line}\n`]])
    assert.strictEqual(line, recorder.line())
  })

  test('the table cuts a long list between runs, and gives the digest of all of it', () => {
    const row = (tuples: string) => {
      const table = executedTable([
        { harness: 'sequence', variant: 'v', profile: 'ci', count: 1, tuples },
      ])
      const cells = table.split('\n')[2].split(' | ')
      return { shown: cells[4], digest: cells[5] }
    }
    const long = Array.from({ length: 40 }, (_, index) => `${index * 2 + 10}@8`).join(',')
    const { digest, shown } = row(long)

    assert.strictEqual(row('1-2@8').shown, '`1-2@8`')
    assert.include(digest, sha256Hex(long))
    assert.match(shown, /^`(\d\d@8,)+…,88@8`$/)
    assert.isBelow(shown.length, 135)
    // One run is never cut, however long it is.
    assert.strictEqual(row('1'.repeat(200)).shown, `\`${'1'.repeat(200)}\``)
    assert.strictEqual(executedTable([]), 'No executed lines found.\n')
  })
})
