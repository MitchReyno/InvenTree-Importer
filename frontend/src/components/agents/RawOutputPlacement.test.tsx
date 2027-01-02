import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { SessionFailureSummaryDto } from '@invimport/contracts'
import { composerGate } from '#/test/composer'
import { render } from '#/test/render'
import { S, sessionRow } from '#/test/agent-sessions'
import { H, attemptHeader, history, sentAttempt } from '#/test/session-history'
import { debugModeController } from '#/debug/debug-mode'
import { SessionRowItem } from '#/components/processing/session/SessionRowItem'
import { shownSession } from '#/processing/shown-session'
import { SessionPageHeader } from '#/components/processing/session/SessionPageHeader'
import { AttemptDivider } from '#/components/processing/session/AttemptDivider'
import { SessionPanel } from '#/components/processing/session/SessionPanel'
import { AgentSessionTable } from './AgentSessionTable'
import type { RawOutputReader } from './RawOutputDialog'

const FAILURE: SessionFailureSummaryDto = {
  id: S.failure(1),
  category: 'tool_policy',
  summary: 'An operation was refused.',
  recovery: 'Start a fresh session.',
  details_available: true,
  failed_at: '2026-11-06T01:10:00.000Z',
}

function reader() {
  return {
    rawOutput: vi
      .fn<RawOutputReader['rawOutput']>()
      .mockResolvedValue({ turn_count: '1', turns: [{ turn: '1', available: false }] }),
    rawOutputTurn: vi.fn<RawOutputReader['rawOutputTurn']>(),
  }
}

afterEach(() => {
  act(() => debugModeController().setEnabled(false))
})

test('a failed Agents row offers Raw output with debug mode off, with no code or ID shown', async () => {
  const read = reader()
  const failure = vi.fn()
  const user = userEvent.setup()
  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Sessions"
      rows={[sessionRow({ state: 'failed', session_state: 'failed', failure: FAILURE })]}
      names={{ title: 'Batch', subjects: new Map([[S.lot(1), 'Lot one']]) }}
      loadFailure={failure}
      rawOutput={read}
    />,
  )

  const button = screen.getByRole('button', { name: /^Raw output: / })
  expect(screen.queryByRole('region', { name: 'Failure details' })).not.toBeInTheDocument()
  expect(document.body.textContent).not.toContain(S.attempt(1))
  await user.click(button)

  expect(await screen.findByRole('dialog', { name: /Raw output/ })).toBeInTheDocument()
  expect(read.rawOutput).toHaveBeenCalledWith(S.attempt(1), expect.any(AbortSignal))
  expect(failure).not.toHaveBeenCalled()
})

test('a running Agents row offers no Raw output', () => {
  render(
    <AgentSessionTable
      freshReason={() => undefined}
      caption="Sessions"
      rows={[sessionRow({ state: 'running', session_state: 'running' })]}
      names={{ title: 'Batch', subjects: new Map() }}
      rawOutput={reader()}
    />,
  )

  expect(screen.queryByRole('button', { name: /Raw output/ })).not.toBeInTheDocument()
})

test("a failed Processing row offers Raw output even when its failure's cause wasn't read", async () => {
  const read = reader()
  const user = userEvent.setup()
  render(
    <ul>
      <SessionRowItem
        session={{
          jobId: H.job,
          step: 'research',
          subject: 'Lot one',
          lotId: H.lot,
          state: 'failed',
          status: null,
          attemptId: H.attempt,
          failureUnread: true,
        }}
        paused={false}
        onOpen={vi.fn()}
        recovery={{ rawOutput: read }}
      />
    </ul>,
  )

  await user.click(screen.getByRole('button', { name: /^Raw output: / }))

  expect(await screen.findByRole('dialog', { name: /Raw output/ })).toBeInTheDocument()
  expect(read.rawOutput).toHaveBeenCalledWith(H.attempt, expect.any(AbortSignal))
})

function header(
  state: 'failed' | 'finished' | 'running',
  read: RawOutputReader,
  failure?: SessionFailureSummaryDto,
) {
  const given = attemptHeader({
    state: { failed: 'failed', finished: 'ready', running: 'running' }[state] as 'failed',
    session_state: state,
    ...(failure ? { failure } : {}),
  })
  const attempt = sentAttempt(given)
  const session: Parameters<typeof SessionPageHeader>[0]['session'] = {
    batch_id: H.batch,
    job_id: H.job,
    stage: 'research',
    subject_id: H.lot,
    current_attempt_id: H.attempt,
    inbox_acked_seq: '0',
    attempts: [attempt],
    start_fresh: { allowed: false, reason: 'session_not_replaceable' },
  }
  return (
    <SessionPageHeader
      title="Research · Lot one"
      session={session}
      shown={shownSession(session, 'current', { job: undefined, standing: 'current' })}
      standing="current"
      rawOutput={read}
    />
  )
}

test('the session page header offers Raw output for a failed session whatever the debug mode', () => {
  render(header('failed', reader()))

  expect(screen.getByRole('button', { name: 'Raw output' })).toBeInTheDocument()
})

test('a finished session offers Raw output only in debug mode, and turning it off closes the dialog', async () => {
  const read = reader()
  const user = userEvent.setup()
  const { rerender } = render(header('finished', read))
  expect(screen.queryByRole('button', { name: 'Raw output' })).not.toBeInTheDocument()

  act(() => debugModeController().setEnabled(true))
  rerender(header('finished', read))
  const block = screen.getByRole('group', { name: 'Debug: Session' })
  await user.click(within(block).getByRole('button', { name: 'Raw output' }))
  expect(await screen.findByRole('dialog', { name: /Raw output/ })).toBeInTheDocument()

  act(() => debugModeController().setEnabled(false))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.queryByRole('button', { name: 'Raw output' })).not.toBeInTheDocument()
})

test("an earlier failed attempt's divider opens that attempt's turns", async () => {
  const read = reader()
  const user = userEvent.setup()
  render(
    <AttemptDivider
      attempt={sentAttempt(
        attemptHeader({ id: H.attempt, state: 'failed', session_state: 'failed' }),
        false,
      )}
      rawOutput={read}
    />,
  )

  await user.click(screen.getByRole('button', { name: /^Raw output: Attempt 1/ }))

  expect(await screen.findByRole('dialog', { name: /Raw output/ })).toBeInTheDocument()
  expect(read.rawOutput).toHaveBeenCalledWith(H.attempt, expect.any(AbortSignal))
})

test("a failed session's drawer offers Raw output for its current attempt", async () => {
  const read = reader()
  const user = userEvent.setup()
  const failed = attemptHeader({ state: 'failed', session_state: 'failed', failure: FAILURE })
  const client = {
    chat: vi.fn(),
    history: vi.fn().mockResolvedValue(history([], { attempts: [failed] })),
    ...read,
  }
  // Only the job identity is read by this component.
  render(
    <SessionPanel
      batchId="batch"
      job={{ id: H.job, stage: 'research', attempt_id: H.attempt } as never}
      client={client}
      composer={composerGate()}
      standing="current"
    />,
  )

  await user.click(await screen.findByRole('button', { name: 'Raw output' }))

  expect(await screen.findByRole('dialog', { name: /Raw output/ })).toBeInTheDocument()
  expect(read.rawOutput).toHaveBeenCalledWith(H.attempt, expect.any(AbortSignal))
})

test('a failed session in debug mode offers Raw output once, outside the debug block', () => {
  act(() => debugModeController().setEnabled(true))
  render(header('failed', reader()))

  expect(screen.getAllByRole('button', { name: 'Raw output' })).toHaveLength(1)
  const block = screen.getByRole('group', { name: 'Debug: Session' })
  expect(within(block).queryByRole('button', { name: 'Raw output' })).not.toBeInTheDocument()
})

test('a running turn with a retained diagnostic, as a pending reap leaves, offers no Raw output with debug off', () => {
  render(header('running', reader(), FAILURE))

  expect(screen.queryByRole('button', { name: 'Raw output' })).not.toBeInTheDocument()
})
