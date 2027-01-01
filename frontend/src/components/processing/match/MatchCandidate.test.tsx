import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { validate, type MatchCandidateDto } from '@invimport/contracts'
import { matchPart } from '#/test/match'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { MatchCandidate } from './MatchCandidate'

const show = (candidate: MatchCandidateDto) =>
  render(<MatchCandidate candidate={candidate} />).container

test('a Part shows its keys, and what InvenTree has and lacks of it', () => {
  const container = show(
    matchPart({
      missing: [{ kind: 'datasheet' }],
      parameters_known: false,
      stock: [
        { pk: '9', batch: '2540', quantity: '12' },
        { pk: '10', batch: '2540', quantity: '3' },
      ],
    }),
  )

  expect(container).toHaveTextContent('IC-1 · LM358N')
  expect(screen.getByLabelText('Matched by')).toHaveTextContent('LM358N + Texas Instruments')
  const has = screen.getByLabelText('InvenTree has, for IC-1')
  expect(has).toHaveTextContent('image')
  expect(has).toHaveTextContent('manufacturer Part')
  expect(has).toHaveTextContent('missing datasheet')
  expect(has).toHaveTextContent('key parameters couldn’t be checked')
  expect(container).toHaveTextContent(
    'Stock with this batch code: #9 · batch 2540 · 12; #10 · batch 2540 · 3',
  )
})

test('a Part with no IPN goes by its name once, and only known facts are said', () => {
  const container = show(matchPart({ part: { pk: '144', name: 'LM358N', has_image: true } }))
  expect(container.querySelector('b')!.parentElement).toHaveTextContent(/^LM358N$/)
  expect(container).not.toHaveTextContent('couldn’t be checked')
  expect(container).not.toHaveTextContent('Stock with')
})

test('a competing lot is said not to be in InvenTree', () => {
  const lot = {
    kind: 'lot',
    lot_id: H.lot,
    lot_label: 'Packet B',
    batch_id: H.batch,
    batch_title: 'Attic box',
    matched_by: matchPart().matched_by,
  } as MatchCandidateDto
  validate('MatchCandidate', lot)
  const container = show(lot)

  expect(container).toHaveTextContent('Packet B in Attic box')
  expect(container).toHaveTextContent('it isn’t in InvenTree')
  expect(screen.queryByLabelText(/^InvenTree has/)).toBeNull()
})

test('a Part that isn’t purchaseable says its company parts weren’t checked', () => {
  show(matchPart({ company_parts_apply: false }))
  const has = screen.getByLabelText('InvenTree has, for IC-1')

  expect(has).toHaveTextContent('manufacturer and supplier Parts weren’t checked')
  expect(has).not.toHaveTextContent('manufacturer Part')
})
