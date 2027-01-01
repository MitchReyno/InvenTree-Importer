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

/** An identity answer as each press plans it, with a new ID for a manufacturer InvenTree lacks. */
function identity(manufacturer: string, revision = '9'): CaptureEditDto {
  const planned = identityAnswerEdits(
    identityBatch({ mode: 'create', spec: identitySpec() }),
    IDENTITY_IDS.lot,
    { mpn: 'X1', manufacturer },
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

test('an identity is the same though each press gives its new manufacturer another ID', () => {
  const first = askedFor(identity('Kingbright'))
  expect(identity('Kingbright').change).not.toEqual(identity('Kingbright').change)
  expect(askedFor(identity('Kingbright'))).toBe(first)
  expect(askedFor(identity('Kingbright', '12'))).toBe(first)
  expect(askedFor(identity('Everlight'))).not.toBe(first)
})

test('an edit that answers no question is another one on a newer batch', () => {
  const edit = (revision: string): CaptureEditDto => ({
    expected_revision: revision,
    change: { kind: 'lot_exclusion', lot_id: IDENTITY_IDS.lot, reason: 'Damaged' },
  })

  expect(askedFor(edit('9'))).toBe(askedFor(edit('9')))
  expect(askedFor(edit('12'))).not.toBe(askedFor(edit('9')))
})
