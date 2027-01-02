import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { at, attemptHeader, H, history, type GivenAttempt } from '#/test/session-history'
import { shownSession } from '#/processing/shown-session'
import { SessionDrawerHeader } from './SessionDrawerHeader'

function show(attempts: GivenAttempt[], lots?: Parameters<typeof SessionDrawerHeader>[0]['lots']) {
  const { session } = history([], { attempts })
  render(
    <SessionDrawerHeader
      session={session}
      shown={shownSession(session, 'current', { job: undefined, standing: 'current' })}
      historyStanding="current"
      fullSession="#full"
      lots={lots}
    />,
  )

  return screen.getByLabelText('Session details')
}

test('a session says its model, where it ran and its web access', () => {
  const header = show([attemptHeader()])
  expect(header).toHaveTextContent(/Opus 5\.5 · agent VM · web on · /)
  expect(header.querySelectorAll('time')).toHaveLength(1)
  expect(header).not.toHaveTextContent('Attempt 1')
  expect(screen.getByRole('link', { name: 'Open full session' })).toHaveAttribute('href', '#full')
})

test.each([
  [{ web: { public_pages: false, prefer_datasheets: true } }, 'web off'],
  [{ web: null }, 'no web'],
])('%o reads as %s', (change, words) => {
  expect(show([attemptHeader(change)])).toHaveTextContent(words)
})

test('a session of several attempts spans them all, and names the current one', () => {
  const first = attemptHeader({ state: 'failed', session_state: 'failed' })
  const second = attemptHeader({
    id: H.attempt2,
    number: 2,
    queued_at: at(5),
    started_because: 'after_failure',
    state: 'ready',
    session_state: 'finished',
    ended: { at: at(9), source: 'transition' },
  })
  const header = show([first, second])
  expect(header).toHaveTextContent('Attempt 2 ·')
  const times = [...header.querySelectorAll('time')].map((time) => time.getAttribute('datetime'))
  expect(times.slice(0, 2)).toEqual([at(1), at(9)])
})

test('a session with no model of its own is the fixture', () => {
  const attempt = attemptHeader({ selection: null, actual_model: null, runs_on: 'fixture' })
  expect(show([attempt])).toHaveTextContent('Deterministic fixture · fixture ·')
})

test('a group’s lots are listed with it', () => {
  show([attemptHeader()], [{ lotId: H.lot, label: 'Packet A', status: { kind: 'held' } }])
  expect(screen.getByRole('list', { name: 'Lots in this session' })).toHaveTextContent('Packet A')
})
