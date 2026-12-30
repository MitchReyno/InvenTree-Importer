import type { SealedMatchDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim, longestAlone, notedPhotos } from '#test/support/fake-lot-claim.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { UNBOUND } from '#test/support/match-results.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { reserveProcessingMedia, reservedMediaFor } from '#/processing/media.service.ts'
import { sealLotAlone } from './claim-input.service.ts'
import { prepareSessionAttempt } from './session-attempts.service.ts'

useSystemClock()

const [LOT] = LOTS as [(typeof LOTS)[0]]

/** Three waiting lots, each claimed alone, and the first as sealed before its claim. */
function world(batch?: NonNullable<Parameters<typeof fakeLotClaim>[0]>['batch']) {
  const fake = fakeLotClaim({ cap: 1, batch })
  const sealing = async () => {
    const client = await fake.pool.connect()
    const { snapshot } = await captureInTransaction(client, fake.config, BATCH, false)
    const media = reservedMediaFor(
      await reserveProcessingMedia(client, fake.config, snapshot, [LOT.lot]),
      LOT.lot,
    )
    return { client, snapshot, media }
  }
  const alone = async (retained?: SealedMatchDto, queuedStep?: { text: string | null }) => {
    const { client, snapshot, media } = await sealing()
    const { config } = fake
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
  return { ...fake, alone, claimed, sealing }
}

describe('sealing a lot alone', () => {
  test('gives the very input its claim then seals', async () => {
    const retained: SealedMatchDto = {
      outcome: { revision: '1', basis: { kind: 'clear' } },
      binding: UNBOUND,
      identity_revision: '1',
      mode: { stage: 'research', mode: 'identify' },
    }
    for (const [match, text] of [
      [undefined, null],
      [retained, null],
      // One kept from an earlier identity no longer decides the mode.
      [{ ...retained, identity_revision: '9' }, 'Prefer the datasheet.'],
    ] as const) {
      const { alone, claim, claimed, job } = world({
        photos: [{ n: 1, lots: [LOT.lot], note: 'LED 0603 red' }],
      })
      Object.assign(job(LOT.job)!, { retry_match: match ?? null, step_instructions: text })

      const { bytes } = await alone(match, { text })

      await claim()
      assert.strictEqual(bytes.toString(), claimed().toString())
    }
  })

  test('refuses exactly what its claim would fail for its size', async () => {
    const longest = await longestAlone()

    const exact = world({ photos: notedPhotos(LOT.lot, 10, longest) })
    await exact.alone()
    await exact.claim()
    assert.strictEqual(exact.states()[0], 'queued')

    const over = world({ photos: notedPhotos(LOT.lot, 10, longest + 1) })
    await expect(over.alone()).rejects.toMatchObject({ code: 'processing_input_capacity' })
    // Only the group a claim names, of this lot alone, puts it over.
    const { client, snapshot, media } = await over.sealing()
    const job = { id: LOT.job, subject_id: LOT.lot, stage: 'research' as const }
    await prepareSessionAttempt(client, over.config, over.config.profileId, snapshot, job, media)
    await over.claim()
    assert.strictEqual(over.states()[0], 'failed')
  })

  test('gives nothing for a lot Match holds', async () => {
    const { alone, searchAgain } = world()
    searchAgain(LOT.lot, {})

    await expect(alone()).rejects.toMatchObject({ code: 'match_waiting' })
  })
})
