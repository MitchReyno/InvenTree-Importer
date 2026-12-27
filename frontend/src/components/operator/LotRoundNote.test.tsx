import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { LotRoundDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { render } from '#/test/render'
import { LotRoundNote } from './LotRoundNote'

const BATCH = testId('a', 1)
const RUN = testId('e', 2)

const show = (facts: Partial<LotRoundDto>, closed = false) =>
  render(
    <LotRoundNote
      batchId={BATCH}
      closed={closed}
      round={{ round_number: '2', run_id: RUN, outcome: 'not_made', live: false, ...facts }}
    />,
  ).container

it('is empty for a lot no round had', () => {
  const { container } = render(<LotRoundNote batchId={BATCH} round={undefined} closed={false} />)
  expect(container).toBeEmptyDOMElement()
})

it('names the item a round added, and links the round', () => {
  expect(show({ outcome: 'made', live: true, stock_item: '60' })).toHaveTextContent(
    'Round 2 added this lot to InvenTree as stock item #60.',
  )
  expect(screen.getByRole('link', { name: 'Round 2' })).toHaveAttribute(
    'href',
    `#${BATCH}/changes/added/${RUN}`,
  )
})

it('says why a round didn’t add it, and to prepare again only a lot that can be', () => {
  const refused: Partial<LotRoundDto> = {
    rejected: true,
    refused_fields: ['purchase_price_currency'],
  }
  const why = 'Round 2 didn’t add this lot: InvenTree refused its currency.'
  expect(show(refused).textContent).toMatch(
    new RegExp(`${why} Correct it if you need to, then prepare it again.$`),
  )
  expect(show(refused, true).textContent).toMatch(new RegExp(`${why}$`))
  expect(show({ live: true }, true).textContent).toMatch(
    new RegExp(`Round 2 didn’t add this lot, but isn’t finished.$`),
  )
})
