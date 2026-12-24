import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { batchHref } from '#/navigation/batch-route'
import { matchPart, matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { MatchBatchAnswer } from './MatchBatchAnswer'

const second = '60000000-0000-4000-8000-000000000002'
const questions = [
  matchQuestion(),
  matchQuestion({
    id: second,
    lot_id: H.job,
    title: 'Is this IC-2?',
    candidates: [matchPart({ part: { pk: '145', name: 'NE555', ipn: 'IC-2', has_image: false } })],
  }),
]

function show(unavailableReason?: string) {
  const addStockToEach = vi.fn()
  render(
    <MatchBatchAnswer
      batchId={H.batch}
      questions={questions}
      lotLabel={(id) => (id === H.job ? 'Packet B' : 'Packet A')}
      unavailableReason={unavailableReason}
      busy={false}
      addStockToEach={addStockToEach}
    />,
  )

  return addStockToEach
}

const all = () => screen.getByRole('button', { name: 'Add stock to each (photos only)' })

test('every lot is named with the Part its stock would go to', async () => {
  const addStockToEach = show()
  expect(screen.getByText('2 lots match existing Parts exactly')).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Packet A → .*IC-1/),
    expect.stringMatching(/^Packet B → .*IC-2/),
  ])
  await userEvent.click(all())
  expect(addStockToEach).toHaveBeenCalledTimes(1)
})

test('deciding each lists its own question, and folds away again', async () => {
  show()
  const toggle = screen.getByRole('button', { name: 'Decide each' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(toggle)

  const links = within(screen.getByRole('list', { name: 'Each question' })).getAllByRole('link')
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual(
    [
      ['Packet A: Is this IC-1?', questions[0].id],
      ['Packet B: Is this IC-2?', second],
    ].map(([text, questionId]) => [
      text,
      batchHref(H.batch, { tab: 'processing', step: 'match', questionId }),
    ]),
  )
  await userEvent.click(toggle)
  expect(screen.queryByRole('list', { name: 'Each question' })).toBeNull()
})

test('stock can’t be added while the read is landing', async () => {
  const addStockToEach = show('The read is still landing.')
  await userEvent.click(all())
  expect(addStockToEach).not.toHaveBeenCalled()
})
