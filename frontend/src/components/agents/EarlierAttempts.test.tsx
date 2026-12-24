import { fireEvent, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { EarlierAttempt } from '#/agents/session-list'
import { render } from '#/test/render'
import { at, H } from '#/test/session-history'
import { EarlierAttempts } from './EarlierAttempts'

type Props = Parameters<typeof EarlierAttempts>[0]

const failed: EarlierAttempt = {
  id: H.attempt,
  number: 1,
  state: 'failed',
  sessionState: 'failed',
  at: at(3),
}
const cancelled = { ...failed, id: H.attempt2, number: 2, state: 'cancelled' as const }
const ended = { ...cancelled, sessionState: 'cancelled' as const }

function show(props: Pick<Props, 'count'> & Partial<Props>) {
  const { container } = render(<EarlierAttempts {...props} />)
  const fold = container.querySelector('details')
  if (fold) {
    fold.open = true
  }

  return { container, fold: fold!, label: container.querySelector('summary')?.textContent }
}

test.each<[Pick<Props, 'count'> & Partial<Props>, string]>([
  [{ count: 1 }, '1 earlier attempt'],
  [{ count: 2 }, '2 earlier attempts'],
  [{ count: 1, attempts: [failed] }, '1 earlier attempt failed'],
  [{ count: 2, attempts: [ended, failed] }, '2 earlier attempts ended'],
  // Not all of them are known, so how they ended isn't either.
  [{ count: 2, attempts: [failed] }, '2 earlier attempts'],
  [{ count: 1, attempts: [failed], brief: true }, '1 earlier failed'],
  [{ count: 1, attempts: [ended], brief: true }, '1 earlier ended'],
  [{ count: 2, brief: true }, '2 earlier'],
])('%o is labelled %s', (props, label) => {
  expect(show(props).label).toBe(label)
})

test('each attempt says how it ended, and links to its page where it has one', () => {
  show({
    count: 5,
    attempts: [
      { ...ended, number: 3, state: 'superseded', sessionState: 'queued', occupiesSlot: true },
      { ...ended, id: H.answer, number: 4, state: 'superseded', sessionState: 'cancelled' },
      { ...ended, id: H.failure },
      { ...ended, id: H.note, state: 'superseded', sessionState: 'finished' },
      { ...failed, pageHref: '#page' },
    ],
  })
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Attempt 3.*Replaced by a later attempt · still holds its slot$/),
    expect.stringMatching(/^Attempt 4.*Replaced by a later attempt$/),
    expect.stringMatching(/^Attempt 2.*Cancelled$/),
    expect.stringMatching(/^Attempt 2.*Done$/),
    expect.stringMatching(/^Attempt 1.*the cause wasn’t recorded$/),
  ])
  expect(screen.getAllByRole('link')).toEqual([screen.getByRole('link', { name: 'Attempt 1' })])
})

test.each([
  [2, false, '1 older attempt is on the session page.'],
  [3, true, '2 older attempts are on the session pages of its lots.'],
])('of %i, the ones not listed are pointed to', (count, group, words) => {
  expect(show({ count, group, attempts: [failed] }).container).toHaveTextContent(words)
})

test('opening asks for the attempts; closing doesn’t', () => {
  const [onOpen, onToggle] = [vi.fn(), vi.fn()]
  const { fold } = show({ count: 1, status: 'loading', onOpen, onToggle })
  expect(screen.getByRole('status')).toHaveTextContent('Loading earlier attempts…')
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent(fold, new Event('toggle'))
  fold.open = false
  fireEvent(fold, new Event('toggle'))

  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(onToggle.mock.calls).toEqual([[true], [false]])
})

test('a read that failed says so, and no attempts at all shows nothing', () => {
  show({ count: 1, status: 'failed' })
  expect(screen.getByRole('alert')).toHaveTextContent('couldn’t be loaded')
  expect(screen.queryByRole('status')).toBeNull()
  expect(show({ count: 0 }).container).toBeEmptyDOMElement()
})

test.each([
  ['cancelled', 'waiting_input', 'Cancelled'],
  ['superseded', 'waiting_input', 'Replaced by a later attempt'],
  ['superseded', 'waiting_for_capacity', 'Replaced by a later attempt'],
] as const)(
  'a %s attempt whose session still reads %s says how it ended',
  (state, sessionState, words) => {
    show({ count: 1, attempts: [{ ...ended, state, sessionState }] })
    expect(screen.getByRole('listitem')).toHaveTextContent(new RegExp(`${words}$`))
  },
)
