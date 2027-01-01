import { testId } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import type { CompanyPartChoiceOf } from '#/capture/existing-part-choices.service.ts'
import type { ParameterConfirmation } from '#/records/fills.service.ts'
import { lotPartChanges } from './lot-part-changes.ts'

const LOT = testId('a', 1)
const PART = testId('a', 11)
const DRAFT = testId('d', 6)
const SELLER = testId('d', 7)
const MOUSER = testId('c', 1)

function snapshot(choice: unknown = { mode: 'set', value: { pk: '144' } }) {
  return {
    lots: [{ id: LOT, part_subject_id: PART }],
    parts: [{ id: PART, choice }],
    observations: [{ id: MOUSER, label: 'Mouser' }],
    catalogue_drafts: [{ draft_id: DRAFT, kind: 'manufacturer', value: { name: 'Acme' } }],
    reference_drafts: [{ draft_id: SELLER, kind: 'company', value: { name: 'Rockby' } }],
  } as unknown as CaptureSnapshotDto
}

const confirmed = (fields: Partial<ParameterConfirmation> = {}): ParameterConfirmation => ({
  lot_id: LOT,
  part_pk: '144',
  template_pk: '12',
  value: '5 V',
  source: { kind: 'operator' },
  expected: { row_pk: '55', data: '3 V' },
  ...fields,
})
const chosen = (fields: Partial<CompanyPartChoiceOf> = {}): CompanyPartChoiceOf => ({
  lotId: LOT,
  partPk: '144',
  role: 'supplier',
  choice: {
    company: {
      observation_id: MOUSER,
      target_context_id: testId('c', 2),
      model: 'company',
      pk: '72',
    },
    number: 'SKU-1',
  },
  ...fields,
})
const maker = chosen({
  role: 'manufacturer',
  choice: { company: { draft_id: DRAFT, kind: 'manufacturer' }, number: 'MPN-1' },
})

describe('lot-part-changes', () => {
  test('a lot’s changes name each company as it was chosen', () => {
    assert.deepEqual(lotPartChanges(snapshot(), LOT, [confirmed()], [maker, chosen()]), {
      part_pk: '144',
      parameters: [{ template_pk: '12', value: '5 V', expected: { row_pk: '55', data: '3 V' } }],
      companies: [
        { role: 'manufacturer', company: { draft_id: DRAFT }, name: 'Acme', number: 'MPN-1' },
        { role: 'supplier', company: { pk: '72' }, name: 'Mouser', number: 'SKU-1' },
      ],
    })
  })

  test('a new supplier is named as the batch names it', () => {
    const company = { draft_id: SELLER, kind: 'company' as const }
    const added = chosen({ choice: { company, number: 'R-1' } })
    assert.deepEqual(lotPartChanges(snapshot(), LOT, [], [added])?.companies, [
      { role: 'supplier', company: { draft_id: SELLER }, name: 'Rockby', number: 'R-1' },
    ])
  })

  test('fills, and what was confirmed for another lot or Part, change nothing', () => {
    const others = [
      confirmed({ expected: null }),
      confirmed({ lot_id: testId('a', 2) }),
      confirmed({ part_pk: '9' }),
    ]
    const parts = [chosen({ lotId: testId('a', 2) }), chosen({ partPk: '9' })]
    assert.isUndefined(lotPartChanges(snapshot(), LOT, others, parts))
    assert.isUndefined(lotPartChanges(snapshot({ mode: 'create' }), LOT, [confirmed()], [chosen()]))
  })
})
