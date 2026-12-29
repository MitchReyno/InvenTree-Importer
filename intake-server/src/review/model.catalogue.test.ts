import { assert, describe, test } from 'vitest'
import type { CaptureSettingsIntentDto, CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import {
  catalogueMaterial,
  catalogueSnapshot,
  EPROM,
  MEMORY,
  UNUSED,
} from '#test/support/catalogue-snapshot.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A, VECTOR_PART } from '#test/support/review-vectors.ts'

const batchSettings = (
  selection: CaptureSettingsIntentDto['supplier']['selection'],
): CaptureSettingsIntentDto => ({
  supplier: { absent: false, selection },
  order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
  shared_tags: { manual: [], auto: false },
})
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

  test('the Part is planned as InvenTree stores it, and reviewed as it was typed', () => {
    const typed = catalogueSnapshot({}, { name: '27C256\u00a0', description: 'EPROM\u200e' })
    const [part] = catalogueMaterial(typed).parts
    assert.deepInclude(part!.spec, { name: '27C256', description: 'EPROM' })
    assert.isTrue(catalogueMaterial(typed).effects.every((item) => item.part_label === '27C256'))
    const clean = catalogueSnapshot({}, { name: '27C256', description: 'EPROM' })
    assert.notStrictEqual(digest(typed, VECTOR_PART), digest(clean, VECTOR_PART))

    const emptied = catalogueMaterial(catalogueSnapshot({}, { name: '\u200e' }))
    assert.strictEqual(emptied.parts[0]!.spec.name, '')
    assert.strictEqual(emptied.effects[0]!.part_label, '\u200e', 'a label is never empty')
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
    unused.catalogue_drafts = unused.catalogue_drafts.filter(({ draft_id }) => draft_id !== UNUSED)
    assert.strictEqual(digest(unused, VECTOR_PART), digest(plain, VECTOR_PART))
  })

  test('saving a draft again unchanged keeps the review', () => {
    const plain = catalogueSnapshot()
    const saved = catalogueSnapshot()
    saved.catalogue_drafts = saved.catalogue_drafts.map((draft) => ({ ...draft, version: '9' }))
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

  describe('and a new supplier', () => {
    const named = (n: number) => ({ draft_id: testId('e', n), kind: 'company' as const })
    const snapshot = ({ drafted = 1, chosen = null as number | null, name = 'Rockby' } = {}) => {
      const supplier = { company: named(1), sku: 'R-1' }
      const batch = catalogueSnapshot({}, { supplier })
      const saved = { version: '1', actor_id: batch.actor_id, created_at: batch.updated_at }
      batch.reference_drafts = Array.from({ length: drafted }, (_, n) => ({
        ...named(n + 1),
        value: { name, description: '', also_manufacturer: false, logo: null },
        ...saved,
      }))
      if (chosen !== null) {
        const intent = batchSettings({ mode: 'draft', draft_id: named(chosen).draft_id })
        batch.settings_intent = { value: intent, default_location_draft: null, ...saved }
      }
      return batch
    }

    test('the supplier a Part names is planned beside the one the settings choose', () => {
      const companies = (batch: CaptureSnapshotDto) =>
        catalogueMaterial(batch).companies.map((item) => [item.draftId, item.onlyForParts])
      assert.deepEqual(companies(snapshot()), [[named(1).draft_id, true]])
      // Chosen in the settings too, every line is from it.
      assert.deepEqual(companies(snapshot({ chosen: 1 })), [[named(1).draft_id, undefined]])
      assert.deepEqual(companies(snapshot({ chosen: 2, drafted: 2 })), [
        [named(2).draft_id, undefined],
        [named(1).draft_id, true],
      ])
    })

    test('changing it voids the review of its Part, and a missing one blocks the lots', () => {
      const [plain, renamed] = [snapshot(), snapshot({ name: 'Rockby Electronics' })]
      assert.notStrictEqual(digest(renamed, VECTOR_PART), digest(plain, VECTOR_PART))
      assert.notStrictEqual(digest(renamed, VECTOR_LOT_A), digest(plain, VECTOR_LOT_A))
      const missing = codes(snapshot({ drafted: 0 })).map(([code]) => code)
      assert.deepEqual(missing, ['supplier_draft_missing', 'supplier_draft_missing'])
      const unable = codes(snapshot(), false).map(([code]) => code)
      assert.deepEqual(unable, ['catalogue_draft_unplanned', 'catalogue_draft_unplanned'])
    })
  })
})
