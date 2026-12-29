import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test, type TestContext } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { FIELD_QUESTION_COUNT_MS, fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { batchMatchIn } from '#/processing/match/read.service.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { BATCH } from '#test/support/fake-lot-group.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import type { MatchedBatch } from '#/processing/open-questions.service.ts'
import { fieldQuestionBatches, MAX_FIELD_QUESTION_CHECKS } from './field-questions.service.ts'

useSystemClock()

const HEAD = '7'
/** More batches than one read works out. */
const MANY = Array.from({ length: MAX_FIELD_QUESTION_CHECKS + 2 }, (_, n) => testId('b', n + 1))

/** A batch that asks nothing, read in place of any batch a check opens. */
async function world(t: TestContext) {
  const fake = await fakeProcessingRead()
  const { config } = fake as { config: ProcessingConfig }
  const { snapshot: capture } = await captureInTransaction(fake.client, config, BATCH)
  const quiet: MatchedBatch = { capture, match: await batchMatchIn(fake.client, capture) }
  const time = manualClock()
  useClock(t, time.clock)
  const memory = fieldQuestionMemory()
  const read: string[] = []

  const find = (ids: readonly string[], wanted = ids.length) =>
    fieldQuestionBatches(
      fake.client,
      config,
      ids.map((batch_id) => ({ batch_id, head: HEAD })),
      wanted,
      async (id) => {
        read.push(id)
        return { ...quiet, capture: { ...capture, id: BATCH } }
      },
      memory,
    )

  return { find, memory, read, time }
}

describe('fieldQuestionBatches', () => {
  test('keeps the batches that ask, and no more than are wanted', async (t) => {
    const { find, memory, read } = await world(t)
    const [first, second, third] = MANY as [string, string, string]
    memory.record(first, HEAD, 0)
    memory.record(second, HEAD, 1)
    memory.record(third, HEAD, 2)

    assert.deepEqual(await find([first, second, third]), {
      asking: [second, third],
      unchecked: [],
    })
    assert.deepEqual((await find([first, second, third], 1)).asking, [second])
    assert.deepEqual(read, [])
  })

  test('works out a few batches a read, and says which it left', async (t) => {
    const { find, read } = await world(t)

    const { asking, unchecked } = await find(MANY)

    assert.deepEqual(asking, [])
    assert.deepEqual(read, MANY.slice(0, MAX_FIELD_QUESTION_CHECKS))
    assert.deepEqual(unchecked, MANY.slice(MAX_FIELD_QUESTION_CHECKS))
  })

  test('with no room left, an old count still stands for a batch whose stream has not moved', async (t) => {
    const { find, memory, time } = await world(t)
    for (const id of MANY) {
      memory.record(id, HEAD, 1)
    }
    time.advance(FIELD_QUESTION_COUNT_MS)

    // The first few are worked out again and ask nothing now; the rest keep what they had.
    assert.deepEqual(await find(MANY), {
      asking: MANY.slice(MAX_FIELD_QUESTION_CHECKS),
      unchecked: [],
    })
  })
})
