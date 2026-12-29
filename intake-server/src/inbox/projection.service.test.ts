import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { inboxIdentityProjection, inboxProjection } from './projection.service.ts'

useSystemClock()

const ALL = { archived: 'exclude' } as never

/** The inbox of an operator with one batch of two lots, which no agent has worked on. */
function world() {
  const fake = fakeManualBatch()
  const workflow = async () => {
    const processing = fake.config as unknown as ProcessingConfig
    const { batches } = await inboxProjection(
      fake.pool,
      fake.config,
      ALL,
      processing,
      fieldQuestionMemory(),
    )
    assert.lengthOf(batches, 1)
    return batches[0]!.workflow
  }
  return { ...fake, workflow }
}

describe('projection.service', () => {
  test('a batch’s lots are counted by how far its review has got', async () => {
    const { prepared, recount, workflow } = world()
    assert.deepInclude(await workflow(), {
      lots: 2,
      needs_review: 2,
      ready: 0,
      blocked: 0,
      approved: 0,
      open_questions: 0,
      active_jobs: 0,
      latest_round: null,
      thumbnail: null,
    })

    await prepared()
    assert.deepInclude(await workflow(), { needs_review: 0, ready: 2 })

    await recount(LOTS[0]!, '7')
    assert.deepInclude(await workflow(), { needs_review: 1, ready: 1 }, 'its review is out of date')
  })

  test('approved lots are counted apart, with the round they are in', async () => {
    const { prepared, workflow } = world()
    const { approve } = await prepared()
    await approve()

    const seen = await workflow()

    assert.deepInclude(seen, { lots: 2, approved: 2, ready: 0, needs_review: 0 })
    assert.isNotNull(seen.latest_round)
  })

  test('the plain list names the batches, and reads nothing of their work', async () => {
    const { config, pool, queries } = world()
    const from = queries.length

    const { batches, truncated } = await inboxIdentityProjection(pool, config, ALL)

    assert.isFalse(truncated)
    assert.deepInclude(batches[0], { id: BATCH, title: 'Bench' })
    assert.notProperty(batches[0], 'workflow')
    assert.isFalse(queries.slice(from).some(({ text }) => /processing_|manual_/.test(text)))
  })
})
