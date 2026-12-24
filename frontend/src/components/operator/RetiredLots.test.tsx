import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { a, batch, operatorReview } from '#/test/operator-review'
import { render } from '#/test/render'
import { RetiredLots } from './RetiredLots'

test('each retired lot says how it ended and what replaced it', () => {
  const [split] = operatorReview.retired_lots
  const gone = '3f000000-0000-4000-8000-00000000000f'
  const merged = { ...split, lot_id: a, action: 'merge' as const, successor_lot_ids: [gone, a] }
  render(
    <RetiredLots batch={batch} review={{ ...operatorReview, retired_lots: [split, merged] }} />,
  )

  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Original bag .*SplitInto Bag half$/),
    expect.stringMatching(/^Original bag .*MergedInto Lot 3f000000, Packet A$/),
  ])
  expect(screen.queryByText('No lots have been split or merged.')).toBeNull()
})

test('a batch with none says so', () => {
  render(<RetiredLots batch={batch} review={{ ...operatorReview, retired_lots: [] }} />)
  expect(screen.getByText('No lots have been split or merged.')).toBeVisible()
})
