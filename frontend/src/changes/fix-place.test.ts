import { expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { placeHref, subjectFor } from './fix-place'
import { schemas } from '@invimport/contracts'
import { KINDS, beforeAgain, placeOf, type StepKind } from './round-words'

const [ID, LOT, PART] = [testId('a', 1), testId('b', 1), testId('c', 1)]
const batch = { id: ID, catalogue_drafts: [] } as unknown as CaptureSnapshotDto

it.each<[StepKind, string]>([
  ['create_part', `#${ID}/review/records/part/${PART}`],
  ['parameter_change', `#${ID}/review/records/part/${PART}`],
  ['stock_tags', `#${ID}/review/records/stock_item/${LOT}`],
  ['stock_note', `#${ID}/review/records/stock_item/${LOT}`],
  ['create_company', `#${ID}/capture`],
  ['datasheet_fill', `#${ID}/review/lots/${LOT}`],
  ['part_image', `#${ID}/processing/images?lot=${LOT}`],
])('%s is changed at %s', (kind, href) => {
  expect(placeHref(batch, KINDS[kind].place!, { kind, subject: PART }, LOT)).toBe(href)
})

it('is a link for every place a stopped step of each kind can name', () => {
  const kinds = schemas.SupportedEffectKind.anyOf.map((item) => item.const)
  const conflicts = schemas.SupportedEffectConflict.anyOf.map((item) => item.const)
  const fields = ['quantity', 'location', 'part', 'batch', 'purchase_price']
  const drafts = [{ draft_id: PART, kind: 'category' }]
  const withDraft = { ...batch, catalogue_drafts: drafts } as unknown as CaptureSnapshotDto

  for (const kind of kinds) {
    const places = [
      placeOf({ kind, rejected: true }),
      ...fields.map((field) => placeOf({ kind, rejected: true, refused_fields: [field] })),
      placeOf({ kind, target_deleted: true }),
      beforeAgain({ kind, target_deleted: true })?.place,
      ...conflicts.map((conflict) => beforeAgain({ kind, conflict })?.place),
    ]
    for (const place of new Set(places.filter((named) => named != null))) {
      const link = placeHref(withDraft, place, { kind, subject: PART }, LOT)
      expect.soft(link, `${kind} in ${place}`).toBeDefined()
    }
  }
})

it('is nowhere for a draft retired since, or for a lot’s page with no lot', () => {
  const draft = { kind: 'create_category', subject: testId('d', 1) } as const
  expect(placeHref(batch, 'Records', draft, LOT)).toBeUndefined()
  expect(placeHref(batch, 'Lots', { kind: 'create_stock' }, undefined)).toBeUndefined()
  expect(placeHref(batch, 'Processing › Images', { kind: 'part_image' }, undefined)).toBeUndefined()
})

it('is the list of records for a draft its round doesn’t name', () => {
  expect(placeHref(batch, 'Records', { kind: 'create_category' }, LOT)).toBe(
    `#${ID}/review/records`,
  )
})

it('is the record of the lot’s own Part only for what goes on a Part InvenTree has', () => {
  const own = { part_subject_id: testId('c', 2) }

  const create = { kind: 'create_part', part_subject_id: PART, certainty: 'none' } as const

  const subject = (
    kind: StepKind,
    lot?: { part_subject_id: string | null },
    made = {},
    step = {},
  ) => subjectFor({ kind, part_subject_id: PART, ...step }, lot, [{ ...create, ...made }])

  expect(subject('add_supplier_part', own)).toBe(own.part_subject_id)
  expect(subject('add_supplier_part', { part_subject_id: null })).toBe(PART)
  expect(subject('add_supplier_part')).toBe(PART)
  expect(subject('create_part', own)).toBe(PART)

  // What a new Part was to have is chosen on the made Part, by this round or a later one.
  const later = { prepared_again: { round_number: '2', run_id: null } }
  for (const kind of ['parameter', 'manufacturer', 'supplier'] as const) {
    const again = { may_prepare_again: true }
    expect(subject(kind, own, {}, again)).toBe(PART)
    expect(subject(kind, own, { certainty: 'confirmed' }, again)).toBe(own.part_subject_id)
    expect(subject(kind, own, later, again)).toBe(own.part_subject_id)
    // A lot that can't send it may be on another Part by now.
    expect(subject(kind, own, later)).toBe(PART)
  }
  expect(subject('create_part', own, later)).toBe(PART)
})
