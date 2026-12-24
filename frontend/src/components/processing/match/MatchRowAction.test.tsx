import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { MatchLotDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { matchLot, matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { MatchRowAction } from './MatchRowAction'

const lotId = matchLot().lot_id

function show(match?: MatchLotDto, unavailableReason?: string) {
  const [searchAgain, decideAgain] = [vi.fn(), vi.fn()]
  const { container } = render(
    <MatchRowAction
      batchId={H.batch}
      lotId={lotId}
      label="Packet A"
      match={match}
      unavailableReason={unavailableReason}
      busy={false}
      searchAgain={searchAgain}
      decideAgain={decideAgain}
    />,
  )

  return { container, decideAgain, searchAgain }
}

test.each([
  ['Search: Packet A', undefined],
  ['Search again: Packet A', matchLot()],
  ['Search again: Packet A', { ...matchLot(), state: 'unavailable' as const }],
])('%s searches the lot', async (name, match) => {
  const { decideAgain, searchAgain } = show(match)
  await userEvent.click(screen.getByRole('button', { name }))
  expect(searchAgain.mock.calls).toEqual([[lotId]])
  expect(decideAgain).not.toHaveBeenCalled()
})

test.each(['decided', 'held'] as const)('a lot that is %s can be decided again', async (state) => {
  const { decideAgain, searchAgain } = show({ ...matchLot(), state })
  await userEvent.click(screen.getByRole('button', { name: 'Change: Packet A' }))
  expect(decideAgain.mock.calls).toEqual([[lotId]])
  expect(searchAgain).not.toHaveBeenCalled()
})

test('an open question is answered on its own page', () => {
  const questionId = matchQuestion().id
  show({ ...matchLot(), state: 'question', question_id: questionId })
  expect(screen.getByRole('link', { name: 'Answer: Packet A' })).toHaveAttribute(
    'href',
    batchHref(H.batch, { tab: 'processing', step: 'match', questionId }),
  )
})

test('a search under way has no action', () => {
  expect(show({ ...matchLot(), state: 'searching' }).container).toBeEmptyDOMElement()
})

test.each([undefined, matchLot(), { ...matchLot(), state: 'held' as const }])(
  'an action that can’t run now does nothing',
  async (match) => {
    const { decideAgain, searchAgain } = show(match, 'The read is still landing.')
    const button = screen.getByRole('button')
    expect(button).toHaveAccessibleDescription('The read is still landing.')
    await userEvent.click(button)
    expect([searchAgain, decideAgain].map((call) => call.mock.calls.length)).toEqual([0, 0])
  },
)
