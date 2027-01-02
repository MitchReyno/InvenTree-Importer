import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type {
  ProcessingStateDto,
  SessionContinuationDto,
  SessionStateDto,
} from '@invimport/contracts'
import { render } from '#/test/render'
import { attemptHeader, history } from '#/test/session-history'
import { shownSession } from '#/processing/shown-session'
import { SessionPageHeader } from './SessionPageHeader'

// Written out by hand: an interrupted session continues on a message, so it never reads Failed,
// while one that can't resume has failed (see SessionChatPanel's lines for the same states).
it.each([
  ['interrupted', 'interrupted', 'Interrupted'],
  ['interrupted', 'resume_unavailable', 'Failed'],
  ['failed', 'failed', 'Failed'],
  ['waiting_for_login', 'waiting_for_login', 'Waiting for you'],
  // A session Start fresh replaced, as a page pinned to it shows it; the drawer says the same.
  ['superseded', 'interrupted', 'Replaced'],
  ['cancelled', 'cancelled', 'Cancelled'],
] as const satisfies readonly [ProcessingStateDto, SessionStateDto, string][])(
  'a %s attempt whose session is %s reads %s',
  (state, sessionState, word) => {
    const session = history([], {
      attempts: [attemptHeader({ state, session_state: sessionState })],
    }).session
    render(
      <SessionPageHeader
        title="Research · ATmega328P"
        session={session}
        shown={shownSession(session, 'current', { job: undefined, standing: 'current' })}
        standing="current"
      />,
    )

    expect(
      screen.getByRole('heading', { name: 'Research · ATmega328P' }).parentElement,
    ).toHaveTextContent(word)
  },
)

it.each<[string, SessionContinuationDto, string]>([
  ['replaced', { action: 'replaced', needs: [] }, 'Replaced'],
  // A lot back in the queue: its last session won't continue, though its attempt kept its state.
  ['history', { action: 'history', needs: [] }, 'Ended'],
])('an interrupted attempt whose continuation is %s reads %s', (_, continuation, word) => {
  const session = history([], {
    attempts: [attemptHeader({ state: 'interrupted', session_state: 'interrupted', continuation })],
  }).session
  render(
    <SessionPageHeader
      title="Research · ATmega328P"
      session={session}
      shown={shownSession(session, 'current', { job: undefined, standing: 'current' })}
      standing="current"
    />,
  )
  const title = screen.getByRole('heading', { name: 'Research · ATmega328P' }).parentElement
  expect(title).toHaveTextContent(word)
  expect(title).not.toHaveTextContent('Interrupted')
})
