import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { OperatorImpactDto } from '@invimport/contracts'
import { a, b, batch, c, impact, partId } from '#/test/operator-review'
import { render } from '#/test/render'
import { ImpactSummary } from './ImpactSummary'

const GONE = '3f000000-0000-4000-8000-00000000000f'

function show(changes: Partial<OperatorImpactDto> = {}, excluded?: string[]) {
  render(
    <ImpactSummary
      batch={batch}
      impact={{ ...impact, ...changes }}
      selectedLotIds={[a, GONE]}
      excludedLotIds={excluded}
    />,
  )

  return Object.fromEntries(
    screen
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling!.textContent]),
  )
}

test('everything the change touches is named, by number once its name is gone', () => {
  const facts = show(
    {
      affected_part_ids: [partId, GONE],
      invalidated_review_subject_ids: [partId, a],
      affected_lot_ids: [a, b],
      retired_lot_ids: [c],
      created_lots: [{ lot_id: GONE, label: 'New half' }] as OperatorImpactDto['created_lots'],
      created_part: { part_subject_id: GONE, label: 'New Part' } as unknown as NonNullable<
        OperatorImpactDto['created_part']
      >,
      stale_preparation_ids: [GONE],
    },
    [b],
  )

  expect(screen.getByRole('region', { name: 'Impact preview' })).toHaveTextContent(
    'Nothing has been saved.',
  )
  expect(facts).toEqual({
    'Lots in this change': 'Packet A, Lot 3f000000',
    'Not included': 'Packet B',
    'Shared Parts affected': 'Shared resistor, Part proposal 3f000000',
    'Reviews invalidated': 'Shared resistor (shared Part), Packet A',
    'Lots whose review facts change': 'Packet A, Packet B',
    'Lots retired': 'Original bag',
    'Lots created': 'New half',
    'Part proposal created': 'New Part',
    'Unapproved preparations made stale': '1',
  })
})

test('what it leaves alone is said as none', () => {
  const facts = show()
  expect(facts).toMatchObject({
    'Not included': 'None',
    'Lots retired': 'None',
    'Unapproved preparations made stale': '0',
  })
  expect(facts).not.toHaveProperty('Part proposal created')
})
