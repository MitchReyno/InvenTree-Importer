import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { recordsReader } from './reader.service.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { ledLot, facts } from '#test/support/lead-facts.ts'

useSystemClock()

describe('an estimate the facts no longer support', () => {
  test('a quantity no longer determined withdraws the estimate in Review', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const why = 'The reel label is torn across the count.'
    const unknown = await result(
      session.propose(
        lead,
        facts(led, {
          quantity: {
            determined: false,
            why,
            question: { prompt: 'How many LEDs are on the reel?', free_text: true },
          },
        }),
      ),
    )
    assert.strictEqual(unknown.ok, true, JSON.stringify(unknown))

    const { fixture } = batch
    const records = await recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: fixture.config.targetContextId,
      },
      fixture.config,
      false,
    )(batch.batchId)
    const stock = records.records.find((record) => record.key === `stock_item:${led.lot.id}`)!
    const quantity = stock.fields.find((field) => field.name === 'quantity')!
    assert.deepEqual(quantity.origin, {
      kind: 'undetermined',
      step: 'examine',
      proposal_id: String(unknown.id),
      why,
    })
    // Nothing proposes a quantity for the operator to accept.
    assert.deepEqual(
      (stock.proposed_values ?? []).filter((value) => value.field === 'quantity'),
      [],
    )
  })
})
