import type {
  CaptureEditDto,
  CaptureEvidenceObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { selectedProfile } from '@invimport/test-kit'
import { check } from '@invimport/test-kit/sequence'
import { assert, describe, test } from 'vitest'
import { readEvidenceObservations } from './evidence-observation-read.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { FIRST, SECOND, fakeLead } from '#test/support/fake-lead.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { OTHER_PHOTO } from '#test/support/fake-photo-batch.ts'
import { regionSteps, runRegionSequence, type RegionWorld } from '#test/support/region-sequence.ts'

useSystemClock()

/** Five regions of the fake batch, two of them on the photo that stays. */
function world(): RegionWorld {
  const lead = fakeLead()
  const ids = [1, 2, 3, 4, 5].map((n) =>
    lead.observe(n, FIRST, n % 2 ? {} : { evidence_version_id: OTHER_PHOTO }),
  )
  // What the whole batch last showed, from a save's answer where there is one: reading it is slow.
  let whole: CaptureEvidenceObservationDto[] | undefined
  return {
    lots: [FIRST, SECOND],
    read: async () => {
      const { observations } = await readEvidenceObservations(lead.client, BATCH)
      whole ??= await lead.shown()
      assert.deepEqual(whole, observations, 'the batch shows its regions otherwise')
      return { revision: lead.revision(), evidence_observations: observations }
    },
    stored: async () =>
      ids.map((id) => ({
        id,
        lot: (lead.lotOf(id) as string | undefined) ?? null,
        sameItemAs: lead.find(id)!.same_item_as as string | null,
      })),
    send: async (change, revision) => {
      const photo = lead.removed.photo
      try {
        const answer = await lead.send(change as CaptureEditDto['change'], revision)
        const { evidence_observations } = answer as CaptureSnapshotDto
        // A photo changed meanwhile may or may not be in the answer.
        whole = lead.removed.photo === photo ? evidence_observations : undefined
        return 'saved'
      } catch (error) {
        return (error as { code?: string }).code ?? String(error)
      }
    },
    setPhoto: async (state) => {
      lead.removed.photo = state === 'remove'
      whole = undefined
    },
  }
}

describe('evidence-observations.service', () => {
  test('no order of moves, marks and deleted photos ends a mark nobody saw', async () => {
    const totals = { saved: 0, region_changed: 0, revision_conflict: 0, hidden_moved: 0 }
    await check('intake/region-edits', 'fake', [regionSteps], async (steps) => {
      const counts = await runRegionSequence(world(), steps)
      for (const outcome of Object.keys(totals) as (keyof typeof totals)[]) {
        totals[outcome] += counts[outcome]
      }
    })
    // At CI's count the steps reach every answer, and a move that takes a hidden region.
    assert.isTrue(
      selectedProfile() === 'quick' || Object.values(totals).every((count) => count > 0),
      JSON.stringify(totals),
    )
  })
})
