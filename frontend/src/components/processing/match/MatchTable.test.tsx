import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { matchLot, matchOutcome, matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { at, H } from '#/test/session-history'
import { MatchTable, type MatchRow } from './MatchTable'

function show(rows: MatchRow[], busyLot: string | null = null) {
  const [searchAgain, decideAgain] = [vi.fn(), vi.fn()]
  render(
    <MatchTable
      batchId={H.batch}
      rows={rows}
      standing="current"
      questions={[matchQuestion()]}
      busyLot={busyLot}
      searchAgain={searchAgain}
      decideAgain={decideAgain}
    />,
  )

  const cells = (label: string) =>
    within(screen.getByRole('row', { name: new RegExp(label) }))
      .getAllByRole('cell')
      .map((cell) => cell.textContent)

  return { cells, decideAgain, searchAgain }
}

test('a lot Match hasn’t searched says so and can be searched', async () => {
  const { cells, searchAgain } = show([{ lotId: H.otherLot, label: 'Packet A' }])
  const text = cells('Packet A').join('|')
  expect(text).toContain('Not searched yet')
  expect(text).toContain('—')
  await userEvent.click(screen.getByRole('button', { name: 'Search: Packet A' }))
  expect(searchAgain.mock.calls).toEqual([[H.otherLot]])
})

test('a decided lot says when it was answered; one Match settled itself doesn’t', () => {
  const decided = matchLot({ state: 'decided', outcome: matchOutcome(), decided_at: at(3) })
  const { cells } = show([
    { lotId: decided.lot_id, label: 'Packet A', match: decided },
    { lotId: H.otherLot, label: 'Packet B', match: matchLot({ lot_id: H.otherLot }) },
  ])
  expect(cells('Packet A').join('|')).toContain('You answered')
  expect(cells('Packet A').join('|')).toContain('Research and Images in full')
  expect(cells('Packet B').join('|')).toContain('No match: new Part')
  expect(cells('Packet B').join('|')).not.toContain('You answered')
})

test('only the lot being sent is busy', () => {
  show(
    [
      { lotId: H.lot, label: 'Packet A' },
      { lotId: H.otherLot, label: 'Packet B' },
    ],
    H.lot,
  )

  const busy = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-busy')

  expect(busy('Search: Packet A')).toBe('true')
  expect(busy('Search: Packet B')).not.toBe('true')
})

test('an open question’s lot shows what it asks, and links to its answer', () => {
  const question = matchQuestion()
  const { cells } = show([
    {
      lotId: question.lot_id,
      label: 'Packet A',
      match: matchLot({ state: 'question', question_id: question.id }),
    },
  ])
  // The lot itself lists no candidate; the question does.
  expect(cells('Packet A').join('|')).toContain('Exact: IC-1')
  expect(screen.getByRole('link', { name: 'Answer: Packet A' })).toBeVisible()
})
