import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { OperatorImpactDto } from '@invimport/contracts'
import { splitBatch } from '#/test/followed-batch'
import { a, b, d, impact, partId } from '#/test/operator-review'
import { render } from '#/test/render'
import { ImpactSummary } from './ImpactSummary'

const GONE = '3f000000-0000-4000-8000-00000000000f'

function show(changes: Partial<OperatorImpactDto> = {}, selected = [a]) {
  render(
    <ImpactSummary
      batch={splitBatch}
      impact={{ ...impact, ...changes }}
      selectedLotIds={selected}
    />,
  )

  return Object.fromEntries(
    screen
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling!.textContent]),
  )
}

test('a split names the lot it retires, the lots it makes and everything else it touches', () => {
  const facts = show({
    affected_part_ids: [partId],
    invalidated_review_subject_ids: [partId, a],
    affected_lot_ids: [a, b],
    retired_lot_ids: [a],
    created_lots: [
      { lot_id: null, label: 'Packet A · 1' },
      { lot_id: null, label: 'Packet A · 2' },
    ],
    stale_preparation_ids: [GONE],
  })

  expect(screen.getByRole('region', { name: 'Impact preview' })).toHaveTextContent(
    'Nothing has been saved.',
  )
  expect(facts).toEqual({
    'Lots in this change': 'Packet A',
    'Not included': 'Packet B, Bag half',
    'Shared Parts affected': 'Shared resistor',
    'Reviews invalidated': 'Shared resistor (shared Part), Packet A',
    'Lots whose review facts change': 'Packet A, Packet B',
    'Lots retired': 'Packet A',
    'Lots created': 'Packet A · 1, Packet A · 2',
    'Unapproved preparations made stale': '1',
  })
})

test('a move to a new Part proposal names it', () => {
  const facts = show({ created_part: { part_id: null, label: 'New Part' } })
  expect(facts).toMatchObject({ 'Part proposal created': 'New Part', 'Lots retired': 'None' })
})

test('a lot or Part the batch doesn’t name is given by its number', () => {
  const facts = show({ affected_part_ids: [GONE], affected_lot_ids: [GONE] })
  expect(facts).toMatchObject({
    'Shared Parts affected': 'Part proposal 3f000000',
    'Lots whose review facts change': 'Lot 3f000000',
  })
})

test('what it leaves alone is said as none', () => {
  const facts = show({}, [a, b, d])
  expect(facts).toMatchObject({
    'Not included': 'None',
    'Lots retired': 'None',
    'Unapproved preparations made stale': '0',
  })
  expect(facts).not.toHaveProperty('Part proposal created')
})
