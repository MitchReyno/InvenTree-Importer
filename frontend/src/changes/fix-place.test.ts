import { expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { placeHref } from './fix-place'
import { KINDS, type StepKind } from './round-words'

const [ID, LOT, PART] = [testId('a', 1), testId('b', 1), testId('c', 1)]
const batch = { id: ID, catalogue_drafts: [] } as unknown as CaptureSnapshotDto

it.each<[StepKind, string]>([
  ['create_part', `#${ID}/review/records/part/${PART}`],
  ['parameter_change', `#${ID}/review/records/part/${PART}`],
  ['stock_tags', `#${ID}/review/records/stock_item/${LOT}`],
  ['create_company', `#${ID}/capture`],
  ['datasheet_fill', `#${ID}/review/lots/${LOT}`],
  ['part_image', `#${ID}/processing/images?lot=${LOT}`],
])('%s is changed at %s', (kind, href) => {
  expect(placeHref(batch, KINDS[kind].place!, { kind, subject: PART }, LOT)).toBe(href)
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
