import type { SealedMatchDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { EXAMINED } from '#test/support/fake-lot-work.ts'
import type { FakeMediaBatch } from '#test/support/fake-media-batch.ts'
import { UNBOUND } from '#test/support/match-results.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { decisionModes, outcomeRecord } from '#/processing/match/outcome.ts'
import { reserveProcessingMedia, reservedMediaFor } from '#/processing/media.service.ts'
import { sealLotAlone } from './claim-input.service.ts'

useSystemClock()

const [LOT] = LOTS as [(typeof LOTS)[0]]

/** Three waiting lots, each claimed alone, and the first as sealed before its claim. */
function world(batch?: FakeMediaBatch) {
  const fake = fakeLotClaim({ cap: 1, batch })
  const alone = async (retained?: SealedMatchDto, queuedStep?: { text: string | null }) => {
    const client = await fake.pool.connect()
    const { config } = fake
    const { snapshot } = await captureInTransaction(client, config, BATCH, false)
    const media = reservedMediaFor(
      await reserveProcessingMedia(client, config, snapshot, [LOT.lot]),
      LOT.lot,
    )
    const lot = { jobId: LOT.job, lotId: LOT.lot, stage: 'research' as const, retained }
    return sealLotAlone(client, config, config.profileId, snapshot, lot, media, {
      lockSettings: false,
      queuedStep,
    })
  }
  const claimed = () => {
    const [member] = fake.find('processing_attempt_lot', {
      attempt_id: fake.job(LOT.job)!.current_attempt_id,
    })
    return fake.find('processing_input', { id: member!.input_id })[0]!.manifest_bytes as Buffer
  }
  return { ...fake, alone, claimed }
}

describe('sealing a lot alone', () => {
  test('gives the very input its claim then seals', async () => {
    // Sealed while Research identified the lot
    const retained: SealedMatchDto = {
      outcome: { revision: '1', basis: { kind: 'identify' } },
      binding: UNBOUND,
      identity_revision: '1',
      mode: { stage: 'research', mode: 'identify' },
    }
    const cleared = outcomeRecord(
      LOT.lot,
      2n,
      { kind: 'clear' },
      decisionModes('new_part', undefined),
    )
    for (const [match, clearedSince, text] of [
      [undefined, false, null],
      [retained, false, null],
      // The outcome since then decides the mode.
      [retained, true, 'Prefer the datasheet.'],
    ] as const) {
      const { alone, claim, claimed, conclude, identifying, job, searchAgain } = world({
        photos: [{ n: 1, lots: [LOT.lot], note: 'LED 0603 red' }],
      })
      if (match) {
        identifying(LOT.lot, EXAMINED)
      }
      if (clearedSince) {
        searchAgain(LOT.lot, { identity_revision: '2' })
        conclude(cleared)
      }
      Object.assign(job(LOT.job)!, { retry_match: match ?? null, step_instructions: text })

      const { bytes } = await alone(match, { text })

      await claim()
      assert.strictEqual(bytes.toString(), claimed().toString())
      const mode = match && !clearedSince ? 'identify' : 'full'
      assert.include(bytes.toString(), `"mode":"${mode}"`)
    }
  })

  test('gives nothing for a lot Match holds', async () => {
    const { alone, searchAgain } = world()
    searchAgain(LOT.lot, {})

    await expect(alone()).rejects.toMatchObject({ code: 'match_waiting' })
  })
})
