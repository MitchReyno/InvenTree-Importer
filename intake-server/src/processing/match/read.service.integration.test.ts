import { assert, describe, test } from 'vitest'
import type { BatchMatchDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { ledLot } from '#test/support/field-figures.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { decidedPartOf } from './read.service.ts'

useSystemClock()

const MPN = 'LTST-C191KRKT'

describe('match read.service', () => {
  test('a decided lot’s Part has the MPN and maker its latest search listed', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    await fake.seedMatch({ parts: [{ pk: 415, name: MPN }] })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: MPN, manufacturer: 'Lite-On' })
    await settleMatch(fixture, reader)
    const decided = () =>
      transaction(fixture.api.pool, (client) => decidedPartOf(client, led.lot.id))
    assert.isUndefined(await decided())

    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const question = questions.find((item) => item.lot_id === led.lot.id && item.state === 'open')!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const linked = { decision: 'fill_gaps', targetPartPk: '415' } as const
    assert.deepEqual(await decided(), {
      ...linked,
      identity: { part_pk: '415', makers: [], complete: true },
    })

    const maker = { pk: 61, part: 415, mpn: MPN, manufacturer: 61, manufacturer_name: 'Lite-On' }
    await fake.seedMatch({ parts: [], manufacturerParts: [maker] })
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [led.lot.id] })
    await settleMatch(fixture, reader)
    assert.deepEqual(await decided(), {
      ...linked,
      identity: {
        part_pk: '415',
        makers: [{ mpn: MPN, manufacturer: { pk: '61', name: 'Lite-On' } }],
        complete: true,
      },
    })
  })
})
