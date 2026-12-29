import type { Pool } from 'pg'
import { assert, beforeEach, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { listReadJournal } from '#test/support/list-read-journal.ts'
import { readJournal } from './read-journal.service.ts'

const SCOPE = { batchId: id(1), commandId: id(2), subjectKind: 'lot', subjectId: id(3) } as const
const BUDGET = 1000
let time: ReturnType<typeof manualClock>

/** A journal with a second for its reads, and what it kept of them. */
function journal() {
  const kept = listReadJournal()
  const reads = readJournal(kept.pool as unknown as Pool, SCOPE, BUDGET)
  const outcomes = () => reads.receipts().map(({ sequence, outcome }) => [sequence, outcome])
  const ask = (name: string, send: (remainingMs: number) => Promise<string>) =>
    reads.read(
      { kind: name },
      send,
      (answer) => ({ outcome: 'found', receipt: { outcome: 'found', answer } }),
      'unread',
    )
  return { ...reads, ...kept, ask, outcomes }
}

describe('read-journal.service', () => {
  beforeEach((t) => {
    time = manualClock(0)
    useClock(t, time.clock)
  })

  test('each read is kept in the order it was asked, whichever answers first', async () => {
    const { ask, intents, outcomes, settled, anyUnavailable } = journal()
    let answerFirst = (_answer: string) => {}
    const first = ask('one', () => new Promise((resolve) => (answerFirst = resolve)))
    const second = await ask('two', async () => 'b')
    answerFirst('a')
    assert.deepEqual([await first, second], ['a', 'b'])
    await settled()
    assert.deepEqual(outcomes(), [
      [1, 'found'],
      [2, 'found'],
    ])
    assert.lengthOf(intents, 2)
    assert.isFalse(anyUnavailable())
  })

  test('one still unanswered when the time is up is unavailable, and none is sent after', async () => {
    const { ask, outcomes, anyUnavailable } = journal()
    const left: number[] = []
    const slow = ask('slow', (remainingMs) => {
      left.push(remainingMs)
      time.advance(BUDGET)
      return new Promise<string>(() => {})
    })
    assert.strictEqual(await slow, 'unread')
    const late = ask('late', async (remainingMs) => {
      left.push(remainingMs)
      return 'sent'
    })
    assert.strictEqual(await late, 'unread')
    assert.deepEqual(left, [BUDGET])
    assert.deepEqual(outcomes(), [
      [1, 'unavailable'],
      [2, 'unavailable'],
    ])
    assert.isTrue(anyUnavailable())
  })
})
