import { assert, describe, test } from 'vitest'
import type { BatchMatchDto } from '@invimport/contracts'
import { fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { matchFixture, operatorLots } from '#test/support/match-lots.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { inboxProjection } from './projection.service.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { matchOf, edit } from '#test/support/batch-routes.ts'

useSystemClock()

const MPN = 'LTST-C191KRKT'

describe('projection.service', () => {
  /** What the Batches page says of a batch's work, archived or not. */
  async function workflowOf(fixture: Fixture, batchId: string) {
    const { batches } = await inboxProjection(
      fixture.db.pool,
      { ...fixture.config, mediaEnabled: true },
      { archived: 'include' },
      fixture.config,
      fieldQuestionMemory(),
    )
    return batches.find(({ id }) => id === batchId)!.workflow
  }

  /** The questions it counts. */
  const countOf = async (fixture: Fixture, batchId: string) =>
    (await workflowOf(fixture, batchId))!.open_questions

  test('a batch with a lot from before formation times were kept is listed as unreadable', async (t) => {
    captureLogs(t)
    const { fixture } = await matchFixture(t)
    const old = (await operatorLots(fixture, null)).capture.batch.id
    const other = (await operatorLots(fixture, null)).capture.batch.id
    await transaction(fixture.db.pool, async (client) => {
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query('UPDATE capture_lot SET formed_at=NULL WHERE batch_id=$1', [old])
    })

    assert.isNull(await workflowOf(fixture, old))
    assert.isNotNull(await workflowOf(fixture, other))
  })

  test('a batch whose only question is which match to use counts it, until it is archived', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    await fake.seedMatch({ parts: [{ pk: 415, name: MPN }] })
    await publishIdentity(batch, await ledLot(batch), { mpn: MPN, manufacturer: 'Lite-On' })
    const counted = () => countOf(fixture, batchId)
    assert.strictEqual(await counted(), 0)

    await settleMatch(fixture, reader)

    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const open = questions.filter(({ state }) => state === 'open')
    assert.isNotEmpty(open)
    assert.strictEqual(await counted(), open.length)

    await edit(fixture, batchId, { kind: 'batch', archived: true })
    assert.strictEqual(await counted(), 0)
  })

  test('a match question about a lot made by hand counts before any job exists', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture } = await operatorLots(fixture, null)
    const batchId = capture.batch.id
    assert.strictEqual(await countOf(fixture, batchId), 0)

    await settleMatch(fixture, reader)

    const jobs = await fixture.db.pool.query('SELECT 1 FROM processing_job WHERE batch_id=$1', [
      batchId,
    ])
    assert.strictEqual(jobs.rowCount, 0)
    const { questions } = await matchOf(fixture, batchId)
    const open = questions.filter(({ state }) => state === 'open')
    assert.isNotEmpty(open)
    assert.strictEqual(await countOf(fixture, batchId), open.length)
  })
})
