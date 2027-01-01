import { expect, test } from 'vitest'
import type { CaptureEditDto, FieldAnswerDto } from '@invimport/contracts'
import { identityAnswerEdits } from '#/records/identity-answer'
import { IDENTITY_IDS, identityBatch, identitySpec } from '#/test/identity-batch'
import { askedFor } from './asked-for'

const basis = 'a'.repeat(64)

const answer = (revision: string, option: string): FieldAnswerDto => ({
  lot_id: IDENTITY_IDS.lot,
  field: 'quantity',
  basis,
  answer: { kind: 'choice', option_id: option },
  expected_capture_revision: revision,
})

test('an answer is the same on a newer batch, until its choice or question is another', () => {
  const first = askedFor(answer('9', 'opt-1'))
  expect(askedFor(answer('12', 'opt-1'))).toBe(first)
  expect(askedFor(answer('9', 'opt-0'))).not.toBe(first)
  expect(askedFor({ ...answer('9', 'opt-1'), basis: 'b'.repeat(64) })).not.toBe(first)
})

/** The first edit of an identity answer, with a new ID for a manufacturer InvenTree lacks. */
function identity(part?: Parameters<typeof identityBatch>[0], revision = '9'): CaptureEditDto {
  const planned = identityAnswerEdits(
    identityBatch(part),
    IDENTITY_IDS.lot,
    { mpn: 'X1', manufacturer: 'Kingbright', name: 'LED', categoryId: IDENTITY_IDS.category },
    () => crypto.randomUUID(),
  )
  if ('problem' in planned) {
    throw new Error(planned.problem)
  }
  return {
    expected_revision: revision,
    change: planned.edits[0],
    field_basis: { lot_id: IDENTITY_IDS.lot, basis, manufacturer_name: planned.manufacturerName },
  }
}

test('an answer sent in parts is the same while all of it is, whatever its first part holds', () => {
  const first = askedFor(identity(), 'LED')
  expect(askedFor(identity(undefined, '12'), 'LED')).toBe(first)
  expect(askedFor(identity(), 'Red LED')).not.toBe(first)
})

test('an edit that makes a draft is the same though each press gives the draft another ID', () => {
  const offer = () => identity({ mode: 'create', spec: identitySpec() })

  expect(offer()).not.toEqual(offer())
  expect(askedFor(offer())).toBe(askedFor(offer()))
})

test('an edit that answers no question is another one on a newer batch', () => {
  const edit = (revision: string): CaptureEditDto => ({
    expected_revision: revision,
    change: { kind: 'lot_exclusion', lot_id: IDENTITY_IDS.lot, reason: 'Damaged' },
  })

  expect(askedFor(edit('9'))).toBe(askedFor(edit('9')))
  expect(askedFor(edit('12'))).not.toBe(askedFor(edit('9')))
})
