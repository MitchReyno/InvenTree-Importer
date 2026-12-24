import { assert, describe, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import {
  catalogueMaterial,
  catalogueSnapshot,
  EPROM,
  MEMORY,
  UNUSED,
} from '#test/support/catalogue-snapshot.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A, VECTOR_PART } from '#test/support/review-vectors.ts'

const codes = (snapshot: CaptureSnapshotDto, creates = true) =>
  catalogueMaterial(snapshot, creates).issues.map(({ code, lot_id }) => [code, lot_id])
const digest = (snapshot: CaptureSnapshotDto, id: string) =>
  catalogueMaterial(snapshot)
    .subjects.find((subject) => subject.subjectId === id)!
    .digest.toString('hex')

describe('review of a Part made from catalogue drafts', () => {
  test('the Part keeps its own spec, and brings every draft it needs', () => {
    const material = catalogueMaterial(catalogueSnapshot())
    const { lots } = reviewVectorSnapshot
    assert.isEmpty(material.issues)
    assert.lengthOf(material.parts, 1)
    assert.deepInclude(material.parts[0]!.spec.category, { draft_id: EPROM })
    assert.lengthOf(material.catalogue, 6)
    for (const { record, lotIds } of material.catalogue) {
      assert.notStrictEqual(record.draftId, UNUSED)
      assert.sameMembers(
        lotIds,
        lots.map((lot) => lot.id),
      )
    }
  })

  test('a deployment that can’t create them still says so, and plans none', () => {
    const snapshot = catalogueSnapshot()
    const material = catalogueMaterial(snapshot, false)
    assert.sameMembers(
      material.issues.map(({ code }) => code),
      ['catalogue_draft_unplanned', 'catalogue_draft_unplanned'],
    )
    assert.isEmpty(material.catalogue)
    assert.isEmpty(material.parts)
  })

  test('changing a draft voids the review of the Parts that need it, and no other', () => {
    const plain = catalogueSnapshot()
    for (const values of [
      { memory: { name: 'Memories' } },
      { eprom: { parent: null } },
      { grade: { choices: ['Military'] } },
      { acme: { name: 'ACME' } },
    ]) {
      const changed = catalogueSnapshot(values)
      assert.notStrictEqual(digest(changed, VECTOR_PART), digest(plain, VECTOR_PART))
      assert.notStrictEqual(digest(changed, VECTOR_LOT_A), digest(plain, VECTOR_LOT_A))
    }
    const unused = catalogueSnapshot()
    unused.catalogue_drafts = unused.catalogue_drafts!.filter(({ draft_id }) => draft_id !== UNUSED)
    assert.strictEqual(digest(unused, VECTOR_PART), digest(plain, VECTOR_PART))
  })

  test('saving a draft again unchanged keeps the review', () => {
    const plain = catalogueSnapshot()
    const saved = catalogueSnapshot()
    saved.catalogue_drafts = saved.catalogue_drafts!.map((draft) => ({ ...draft, version: '9' }))
    assert.strictEqual(digest(saved, VECTOR_PART), digest(plain, VECTOR_PART))
  })

  test('a draft InvenTree would refuse blocks its lots, named', () => {
    const snapshot = catalogueSnapshot({ memory: { name: 'Memory <b>' } })
    const { issues } = catalogueMaterial(snapshot)
    assert.lengthOf(issues, 2)
    for (const issue of issues) {
      assert.strictEqual(issue.code, 'catalogue_draft_refused')
      assert.deepEqual(issue.catalogue, { draft_id: MEMORY, kind: 'category', existing: null })
    }
    assert.deepEqual(codes(catalogueSnapshot({ memory: { name: 'I/O & memory' } })), [])
  })

  test('a value its new parameter has no choice for blocks each lot of the Part', () => {
    const found = codes(catalogueSnapshot({ grade: { choices: ['Industrial'] } }))
    assert.sameDeepMembers(
      found,
      reviewVectorSnapshot.lots.map(({ id }) => ['catalogue_value_refused', id]),
    )
  })
})
