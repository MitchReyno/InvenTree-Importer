import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { EXAMINED, fakeLotWork } from '#test/support/fake-lot-work.ts'
import { stageJob, workRestsOn } from './stage-work.service.ts'

useSystemClock()

const { lot: LOT, job: RESEARCH } = LOTS[0]!
const OPERATOR = { kind: 'operator', revision: '1' } as const
const EXAMINE = { kind: 'examine', proposal_id: EXAMINED } as const

/** A client over a lot sealed with these pins, whose searches carried these amendments. */
const lotWork = ({ pins = [], amendments = [] }: { pins?: string[]; amendments?: string[] } = {}) =>
  fakeLotWork({
    pins,
    routes: [
      // `selectSearchedAmendments`
      {
        match: 'SELECT m.lot_id, merged.id FROM public.processing_match m',
        reply: () => amendments.map((id) => ({ lot_id: LOT, id })),
      },
    ],
  }).pool.connect()

describe('stage-work.service', () => {
  test('a stage’s work is its job’s current attempt, and a stage never queued has none', async () => {
    const client = await fakeLotWork().pool.connect()

    const research = await stageJob(client, BATCH, LOT, 'research')
    assert.deepInclude(research?.work, { jobId: RESEARCH, grouped: true })
    assert.isUndefined(await stageJob(client, BATCH, LOT, 'images'))
  })

  test('work rests on an identity alone when that has every proposal it was sealed with', async () => {
    const operator = await lotWork()
    const examine = await lotWork({ pins: [EXAMINED] })

    assert.isTrue(await workRestsOn(operator, BATCH, LOT, 'research', OPERATOR))
    assert.isTrue(await workRestsOn(examine, BATCH, LOT, 'research', EXAMINE))
    assert.isFalse(await workRestsOn(examine, BATCH, LOT, 'research', OPERATOR))
    assert.isFalse(
      await workRestsOn(examine, BATCH, LOT, 'research', {
        kind: 'examine',
        proposal_id: testId('7', 9),
      }),
    )
    assert.isFalse(await workRestsOn(operator, BATCH, LOT, 'images', OPERATOR), 'no work')
  })

  test('an amendment to it dropped since is still one of its own', async () => {
    const dropped = testId('7', 8)
    const amended = await lotWork({ pins: [dropped], amendments: [dropped] })
    const other = await lotWork({ pins: [dropped] })

    assert.isTrue(await workRestsOn(amended, BATCH, LOT, 'research', OPERATOR))
    assert.isFalse(await workRestsOn(other, BATCH, LOT, 'research', OPERATOR))
  })
})
