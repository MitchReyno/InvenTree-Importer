import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { decodeRecordBasis } from '#/execution/record-files/basis.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { ledLot } from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { edit, snapshotOf } from '#test/support/stage-outputs.ts'
import { publishFacts, toldValues } from '#test/support/value-notices.ts'
import type { ManualConfig } from './authority.service.ts'
import { planWithBasis } from './record-basis.service.ts'

useSystemClock()

describe('record-basis.service', () => {
  test('a value the operator put in an agent’s place is theirs, and agrees with no proposal', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const lotId = led.lot.id
    const facts = { quantity: '500', date_code: '2318', condition: 'new' }
    const proposalId = await publishFacts(batch, led, facts)
    const { plan: base } = newRecordsPlan({
      version: 5,
      makes: 'stock',
      details: { batch: '2318', status: '10' },
    })
    const plan = {
      ...base,
      effects: [],
      operations: [{ ...base.operations[0]!, operationKey: lotId }],
    }
    /** Who gave each value, read as preparing does: after the notices, in one transaction. */
    const givers = async () => {
      const capture = await snapshotOf(fixture, batchId)
      const { basis } = await transaction(fixture.api.pool, async (client) => {
        await valueNotices(client, fixture.config, { capture, lotIds: [lotId] })
        return planWithBasis(
          client,
          fixture.config as unknown as ManualConfig,
          fixture.config as unknown as ProcessingConfig,
          capture,
          plan,
        )
      })
      const { values } = decodeRecordBasis(basis!.bytes, basis!.digest.toString('hex'))
      return Object.fromEntries(
        values[lotId]!.map(({ field, ...value }) => [
          field,
          'proposal_id' in value
            ? [value.given_by, value.proposal_id]
            : 'agrees_with' in value
              ? [value.given_by, 'agrees with', value.agrees_with![0]!.proposal_id]
              : [value.given_by],
        ]),
      )
    }
    const inherit = { mode: 'inherit' }

    assert.deepEqual(await givers(), {
      location: ['operator'],
      quantity: ['agent', proposalId],
      batch: ['agent', proposalId],
      status: ['agent', proposalId],
    })
    await edit(fixture, batchId, {
      kind: 'lot',
      id: lotId,
      quantity: { mode: 'set', value: '480' },
      stock: {
        batch: { mode: 'set', value: '2318' },
        condition: { mode: 'set', value: 'damaged' },
        base: { batch: inherit, condition: inherit },
      },
    })
    assert.deepEqual(await toldValues(batch, batch.leadJob), [
      ['condition: new -> Damaged (edit)', 'quantity: 500 -> 480 (edit)'],
    ])
    assert.deepEqual(await givers(), {
      location: ['operator'],
      quantity: ['operator'],
      batch: ['operator', 'agrees with', proposalId],
      status: ['operator'],
    })
  })
})
