import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { FIELD_QUESTION_COUNT_MS, fieldQuestionMemory } from './field-question-memory.ts'

const BATCH = testId('b', 1)

describe('field question memory', () => {
  test('a count stands only for the stream head it was read under', (t) => {
    useClock(t, manualClock().clock)
    const memory = fieldQuestionMemory()
    assert.isUndefined(memory.recall(BATCH, '7'))

    memory.record(BATCH, '7', 2)
    assert.deepEqual(memory.recall(BATCH, '7'), { count: 2, due: false })
    assert.isUndefined(memory.recall(BATCH, '8'))
    assert.isUndefined(memory.recall(testId('b', 2), '7'))

    memory.record(BATCH, '8', 0)
    assert.deepEqual(memory.recall(BATCH, '8'), { count: 0, due: false })
    assert.isUndefined(memory.recall(BATCH, '7'))
  })

  test('an old count is due again, until it is worked out again', (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const memory = fieldQuestionMemory()
    memory.record(BATCH, '7', 2)

    time.advance(FIELD_QUESTION_COUNT_MS - 1)
    assert.isFalse(memory.recall(BATCH, '7')?.due)
    time.advance(1)
    assert.deepEqual(memory.recall(BATCH, '7'), { count: 2, due: true })

    memory.record(BATCH, '7', 2)
    assert.isFalse(memory.recall(BATCH, '7')?.due)
  })
})
