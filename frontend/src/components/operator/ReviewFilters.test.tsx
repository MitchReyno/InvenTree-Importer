import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { FILTER_LABELS, REVIEW_FILTERS } from '#/operator/review-model'
import { b, operatorReview } from '#/test/operator-review'
import { render } from '#/test/render'
import { ReviewFilters } from './ReviewFilters'

type Props = Parameters<typeof ReviewFilters>[0]

function show(props: Partial<Props> = {}) {
  const choose = vi.fn<Props['choose']>()
  render(<ReviewFilters review={operatorReview} filter="all" choose={choose} {...props} />)

  const chip = (id: Props['filter']) =>
    screen.getByRole('button', { name: new RegExp(`^${FILTER_LABELS[id]}`) })

  return { chip, choose }
}

test('each filter counts its lots, retired ones apart', async () => {
  const { chip, choose } = show({ questionLotIds: new Set([b]) })

  expect(screen.getAllByRole('button')).toHaveLength(REVIEW_FILTERS.length)
  expect(chip('all')).toHaveTextContent('3')
  expect(chip('warnings')).toHaveTextContent('1')
  expect(chip('needs_answer')).toHaveTextContent('1')
  expect(chip('changed')).toHaveTextContent('1')
  expect(chip('retired')).toHaveTextContent('1')
  await userEvent.click(chip('retired'))
  expect(choose.mock.calls).toEqual([['retired']])
})

test('questions are not counted before they are read', () => {
  expect(show({ questionsKnown: false }).chip('needs_answer')).not.toHaveTextContent(/\d/)
})
