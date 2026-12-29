import { assert, describe, test, type TestContext } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { FIELD_QUESTION_COUNT_MS, fieldQuestionMemory } from './field-question-memory.ts'
import { batchMatchIn } from './match/read.service.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { BATCH } from '#test/support/fake-lot-group.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import { appQuestionCount, fieldQuestionCount } from './open-questions.service.ts'

useSystemClock()

/** A batch that asks nothing, and the counts kept of it. */
async function world(t: TestContext) {
  const fake = await fakeProcessingRead()
  const { config } = fake as { config: ProcessingConfig }
  const { snapshot: capture } = await captureInTransaction(fake.client, config, BATCH)
  const quiet = { capture, match: await batchMatchIn(fake.client, capture) }
  const time = manualClock()
  useClock(t, time.clock)
  const memory = fieldQuestionMemory()
  const count = () => fieldQuestionCount(fake.client, config, quiet, memory)
  const asked = (doubtful: boolean, archived = false) =>
    appQuestionCount(fake.client, config, { ...capture, archived }, doubtful, memory)
  return { ...fake, asked, capture, count, memory, time }
}

describe('open-questions.service', () => {
  test('a count is worked out once for a stream head, and again once it is due', async (t) => {
    const { capture, count, memory, queries, time } = await world(t)
    const { sequence } = capture.cursor

    assert.strictEqual(await count(), 0)
    assert.deepEqual(memory.recall(capture.id, sequence), { count: 0, due: false })

    memory.record(capture.id, sequence, 3)
    const from = queries.length
    assert.strictEqual(await count(), 3)
    assert.lengthOf(queries.slice(from), 0)

    time.advance(FIELD_QUESTION_COUNT_MS)
    assert.strictEqual(await count(), 0)
  })

  test('fields count only for a batch with a doubtful value that is not archived', async (t) => {
    const { asked, capture, memory } = await world(t)
    memory.record(capture.id, capture.cursor.sequence, 2)

    assert.strictEqual(await asked(true), 2)
    assert.strictEqual(await asked(false), 0)
    assert.strictEqual(await asked(true, true), 0)
  })
})
