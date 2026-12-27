import { assert, describe, test } from 'vitest'
import { EMPTY_REVIEW_CONTEXT } from '#/capture/review-context.service.ts'
import {
  ACME,
  catalogueSnapshot,
  MEMORY,
  type DraftValues,
} from '#test/support/catalogue-snapshot.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A, VECTOR_LOT_B } from '#test/support/review-vectors.ts'
import type { LotPartChanges } from './existing-part-choices.ts'
import { materialize, type LotStageInputs } from './model.ts'

/**
 * The vector batch, whose Part is one InvenTree already has, with the drafts of the catalogue one.
 */
function snapshot(values: DraftValues = {}) {
  const drafted = catalogueSnapshot(values)
  drafted.parts[0]!.choice = structuredClone(reviewVectorSnapshot.parts[0]!.choice)
  return drafted
}

const changes = (company: LotPartChanges['companies'][number]['company']): LotPartChanges => ({
  part_pk: '144',
  parameters: [{ template_pk: '11', value: '1%', expected: { row_pk: '5501', data: '5%' } }],
  companies: [{ role: 'manufacturer', company, name: 'Acme', number: 'MPN-1' }],
})
const drafted = changes({ draft_id: ACME })

/** What Review makes of lot A changing its Part so. */
function review(own?: LotPartChanges, captured = snapshot(), createsCatalogue = true) {
  const inputs: LotStageInputs = { images: [], fills: [], ...(own ? { changes: own } : {}) }
  return materialize(
    captured,
    [VECTOR_LOT_A, VECTOR_LOT_B],
    new Map(),
    EMPTY_REVIEW_CONTEXT,
    new Set(),
    null,
    new Map([[VECTOR_LOT_A, inputs]]),
    new Map(),
    new Map(),
    createsCatalogue,
  )
}
const digests = (material: ReturnType<typeof review>) =>
  new Map(material.subjects.map(({ subjectId, digest }) => [subjectId, digest.toString('hex')]))

describe('review of changes to an existing Part', () => {
  test('only the lot that makes them is reviewed again, and one with none reads as before', () => {
    const none = digests(review())
    const some = digests(review(drafted))
    assert.notStrictEqual(some.get(VECTOR_LOT_A), none.get(VECTOR_LOT_A))
    assert.strictEqual(some.get(VECTOR_LOT_B), none.get(VECTOR_LOT_B))
    const [change] = drafted.parameters
    for (const edited of [
      { ...drafted, parameters: [{ ...change!, value: '2%' }] },
      { ...drafted, parameters: [{ ...change!, expected: { row_pk: '5501', data: '6%' } }] },
      { ...drafted, companies: [{ ...drafted.companies[0]!, number: 'MPN-2' }] },
      { ...drafted, companies: [] },
    ]) {
      assert.notStrictEqual(digests(review(edited)).get(VECTOR_LOT_A), some.get(VECTOR_LOT_A))
    }
  })

  test('a drafted manufacturer is planned for the lot, alone', () => {
    const { catalogue, issues, partChanges } = review(drafted)
    assert.isEmpty(issues)
    assert.deepEqual(
      catalogue.map(({ record, lotIds }) => [record.draftId, lotIds]),
      [[ACME, [VECTOR_LOT_A]]],
    )
    assert.deepEqual([...partChanges], [[VECTOR_LOT_A, drafted]])
    assert.isEmpty(review(changes({ pk: '71' })).catalogue)
  })

  test('a drafted manufacturer that can’t be made blocks the lot', () => {
    const codes = (material: ReturnType<typeof review>) =>
      material.issues.map(({ code, lot_id: lot }) => [code, lot])
    const refused = snapshot({ acme: { name: 'Acme <b>' } })
    assert.deepEqual(codes(review(drafted, refused)), [['catalogue_draft_refused', VECTOR_LOT_A]])
    const unplanned = [['catalogue_draft_unplanned', VECTOR_LOT_A]]
    assert.deepEqual(codes(review(drafted, snapshot(), false)), unplanned)
    // Only a manufacturer can be drafted for a company part.
    assert.deepEqual(codes(review(changes({ draft_id: MEMORY }))), unplanned)
  })
})
