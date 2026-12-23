import type { MediaEvidenceDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { combinedRemovalImpact, removalImpacts, type RemovalImpactInput } from './removal-impact.ts'

/** Present evidence `id` with one version of the same name, linked to `subjects`. */
const photo = (id: string, ...subjects: string[]) =>
  ({
    id,
    linked_subject_ids: subjects,
    versions: [{ id: `${id}-version` }],
  }) as unknown as MediaEvidenceDto

const lot = (id: string, fields: object = {}) => ({ id, part_subject_id: null, ...fields })

const selection = (
  subject_id: string,
  evidence: string,
  destination: 'lot_attachment' | 'part_attachment' = 'lot_attachment',
) => ({
  id: `selection-${subject_id}`,
  subject_id,
  mode: 'selected' as const,
  version_id: `${evidence}-version`,
  destination,
})

interface Batch {
  lots?: object[]
  notes?: { subject_id: string | null; text: string }[]
  predecessors?: [string, string[]][]
  evidence: MediaEvidenceDto[]
  attachments?: RemovalImpactInput['attachments']
}

function batch({ lots = [lot('lot')], notes = [], predecessors = [], ...media }: Batch) {
  return {
    capture: { lots, notes } as unknown as RemovalImpactInput['capture'],
    predecessors: new Map(predecessors),
    attachments: [],
    ...media,
  } satisfies RemovalImpactInput
}

describe('removal-impact', () => {
  test('a photo nothing uses changes nothing', () => {
    assert.deepEqual([...removalImpacts(batch({ evidence: [photo('spare')] }))], [['spare', {}]])
  })

  test("a lot's only photo is its sole evidence; one of two is not, but both together are", () => {
    const only = batch({ evidence: [photo('front', 'lot')] })
    const pair = batch({ evidence: [photo('front', 'lot'), photo('back', 'lot')] })

    assert.deepEqual(removalImpacts(only).get('front'), {
      lot_ids: ['lot'],
      sole_evidence_lot_ids: ['lot'],
    })
    assert.deepEqual(removalImpacts(pair).get('front'), { lot_ids: ['lot'] })
    assert.deepEqual(combinedRemovalImpact(pair, new Set(['front', 'back'])), {
      lot_ids: ['lot'],
      sole_evidence_lot_ids: ['lot'],
      selected_attachment_of: [],
    })
  })

  test('a lot whose only photo is also its attachment loses its evidence with it', () => {
    const impacts = removalImpacts(
      batch({ evidence: [photo('front', 'lot')], attachments: [selection('lot', 'front')] }),
    )

    assert.deepEqual(impacts.get('front'), {
      lot_ids: ['lot'],
      sole_evidence_lot_ids: ['lot'],
      selected_attachment_of: [{ subject_id: 'lot', destination: 'lot_attachment' }],
    })
  })

  test('an attachment of another photo still supports the lot', () => {
    const impacts = removalImpacts(
      batch({
        evidence: [photo('front', 'lot'), photo('back')],
        attachments: [selection('lot', 'back')],
      }),
    )

    assert.deepEqual(impacts.get('front'), { lot_ids: ['lot'] })
    assert.notProperty(impacts.get('back'), 'sole_evidence_lot_ids')
  })

  test("a written note on the lot, its Part or an ancestor supports it; the batch's does not", () => {
    const sole = (subject_id: string | null, text = 'Seen') =>
      removalImpacts(
        batch({
          lots: [lot('lot', { part_subject_id: 'part' })],
          notes: [{ subject_id, text }],
          predecessors: [
            ['lot', ['parent']],
            ['parent', ['grandparent']],
          ],
          evidence: [photo('front', 'lot')],
        }),
      ).get('front')!.sole_evidence_lot_ids

    for (const subject of ['lot', 'part', 'parent', 'grandparent']) {
      assert.isUndefined(sole(subject), subject)
    }
    assert.deepEqual(sole(null), ['lot'])
    assert.deepEqual(sole('other'), ['lot'])
    assert.deepEqual(sole('lot', ' \n'), ['lot'])
  })

  test('a photo of a retired lot feeds only the lots that replaced it', () => {
    const impacts = removalImpacts(
      batch({
        lots: [lot('old', { retired: true }), lot('b-half'), lot('a-half')],
        predecessors: [
          ['a-half', ['old']],
          ['b-half', ['old']],
        ],
        evidence: [photo('front', 'old')],
      }),
    )

    assert.deepEqual(impacts.get('front'), { sole_evidence_lot_ids: ['a-half', 'b-half'] })
  })

  test('a looped lineage ends', () => {
    const input = batch({
      predecessors: [
        ['lot', ['other']],
        ['other', ['lot']],
      ],
      evidence: [photo('front', 'other')],
    })

    assert.deepEqual(removalImpacts(input).get('front'), { sole_evidence_lot_ids: ['lot'] })
  })
})
