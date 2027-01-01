import { useState } from 'react'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { OperatorReviewDto } from '@invimport/contracts'
import type { OperatorReviewClient } from '#/operator/types'
import { a, approvedLot, b, batch, d, operatorReview } from '#/test/operator-review'
import { render } from '#/test/render'
import { TableWorkspace } from './TableWorkspace'

type Props = Parameters<typeof TableWorkspace>[0]

const active = [a, b, d]
const clean = {
  ...operatorReview,
  lots: operatorReview.lots.map((lot) => ({ ...lot, issues: [] })),
}
const approved: OperatorReviewDto = {
  ...clean,
  lots: clean.lots.map((lot) => (lot.lot_id === a ? approvedLot(lot) : lot)),
}

function show(selected: string[], props: Partial<Props> = {}) {
  const reviewLots = vi.fn()
  const setSelection = vi.fn()

  function Table() {
    const [selection, change] = useState(selected)
    return (
      <TableWorkspace
        batch={batch}
        review={clean}
        client={{} as OperatorReviewClient}
        lotIds={active}
        activeLotIds={active}
        disabled={false}
        typedDisabled={false}
        maxReviewLots={2}
        selected={selection}
        setSelection={(ids) => {
          setSelection(ids)
          change(ids)
        }}
        selectable={() => true}
        inspect={vi.fn()}
        reviewLots={reviewLots}
        {...props}
      />
    )
  }

  render(<Table />)

  return { reviewLots, setSelection }
}

const bar = () => within(screen.getByLabelText('Selected lots'))

const action = (name: RegExp) => bar().getByRole('button', { name })

const review = () => action(/^Mark \d+ reviewed$/)

const merge = () => action(/^Merge selected/)

const move = () => action(/^Move selected/)

const box = (name: RegExp) => screen.getByRole('checkbox', { name })

test('nothing is offered until a lot is selected', async () => {
  show([])
  expect(screen.queryByLabelText('Selected lots')).toBeNull()
  await userEvent.click(box(/Packet A/))
  expect(review()).toHaveTextContent('Mark 1 reviewed')
})

test('the selected lots are reviewed together, up to the limit', async () => {
  const { reviewLots } = show([a, b])
  await userEvent.click(review())
  expect(reviewLots.mock.calls).toEqual([[[a, b]]])
  await userEvent.click(box(/Bag half/))
  expect(review()).toBeDisabled()
  expect(bar().getByRole('status')).toHaveTextContent('Review at most 2 lots at once.')
})

test('a lot with an open warning holds up the review it is in', async () => {
  show([a, b], { review: operatorReview })
  expect(review()).toBeDisabled()
  expect(bar().getByRole('status')).toHaveTextContent('Fix blocking problems')
  await userEvent.click(box(/Packet B/))
  expect(review()).toBeEnabled()
  expect(bar().queryByRole('status')).toBeNull()
})

test('it takes two lots to merge, and one to move', () => {
  show([a])
  expect(merge()).toBeDisabled()
  expect(move()).toBeEnabled()
  expect(bar().queryByText(/^Approved lots/)).toBeNull()
})

test('merging opens on the selected lots', async () => {
  show([a, b])
  await userEvent.click(merge())
  expect(screen.getByRole('dialog')).toHaveTextContent('Packet B')
})

test('an approved lot still selected can’t be reviewed, merged or moved', () => {
  show([a, b], { review: approved })
  expect(merge()).toBeDisabled()
  expect(move()).toBeDisabled()
  expect(review()).toBeDisabled()
  expect(bar().getByRole('status')).toHaveTextContent('Fix blocking problems')
  expect(bar().getByText('Approved lots cannot be merged or moved.')).toBeVisible()
})

test('clearing keeps a selection this table doesn’t show', async () => {
  const other = '30000000-0000-4000-8000-000000000099'
  const { setSelection } = show([a, other])
  await userEvent.click(action(/^Clear/))
  expect(setSelection).toHaveBeenLastCalledWith([other])
})

test('all the lots shown are selected and cleared together', async () => {
  const { setSelection } = show([a])
  const all = box(/all/i)
  await userEvent.click(all)
  expect(new Set(setSelection.mock.lastCall![0])).toEqual(new Set(active))
  await userEvent.click(all)
  expect(setSelection).toHaveBeenLastCalledWith([])
})

test('selecting all passes over an approved lot, and clears again', async () => {
  const { setSelection } = show([], { review: approved })
  expect(box(/Packet A/)).toBeDisabled()
  const all = box(/all/i)
  await userEvent.click(all)
  expect(new Set(setSelection.mock.lastCall![0])).toEqual(new Set([b, d]))
  expect(all).toBeChecked()
  await userEvent.click(all)
  expect(setSelection).toHaveBeenLastCalledWith([])
})

test('nothing runs while the review can’t be edited', () => {
  show([a, b], { disabled: true })
  for (const button of [review(), merge(), move()]) {
    expect(button).toBeDisabled()
  }
})
