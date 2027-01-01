import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { HeaderWorkDto } from '@invimport/contracts'
import type { BatchCounts, StageStep } from '#/header/workSegments'
import { batchHref } from '#/navigation/batch-route'
import { WORK_STATE } from '#/components/ui'
import { render } from '#/test/render'
import { at, H } from '#/test/session-history'
import { StageRow } from './StageRow'

type Session = HeaderWorkDto['active_sessions'][number]

function show(
  step: StageStep,
  counts?: BatchCounts,
  sessions: Partial<Session>[] = [],
  reads: { current?: boolean; statusCurrent?: boolean } = {},
) {
  render(
    <StageRow
      batch={H.batch}
      stage="research"
      step={step}
      counts={counts}
      sessions={sessions as Session[]}
      {...reads}
    />,
  )

  return screen.getByRole('link')
}

test('a stage without counts gives its plain reason and links to its page', () => {
  const row = show({ label: 'Research', state: 'not_started' })
  expect(row).toHaveAttribute('href', batchHref(H.batch, { tab: 'processing', step: 'research' }))
  expect(row).toHaveTextContent('Research')
  expect(row).toHaveTextContent('Not started yet')
  expect(row.querySelector('time')).toBeNull()
})

test('a working stage shows its agent’s newest line and when it was said', () => {
  const session = (text: string, minute: number): Partial<Session> => ({
    stage: 'research',
    current: true,
    state: 'running',
    latest_status: { text, at: at(minute) } as Session['latest_status'],
  })

  const row = show({ label: 'Research', state: 'working' }, undefined, [
    session('Reading the datasheet', 3),
    session('Comparing variants', 5),
  ])
  expect(row).toHaveTextContent('Comparing variants · ')
  expect(row).not.toHaveTextContent('Reading the datasheet')
  expect(row).not.toHaveTextContent('An agent is working')
  expect(row.querySelector('time')).toHaveAttribute('datetime', at(5))
})

test('a counted stage says how many lots are ready', () => {
  const none = { ready_lots: 0, failed: 0, questions: 0 }
  // The count reads only the lots and the stage's own ready share.
  const counts = {
    paused: false,
    lots: 5,
    steps: { examine: none, research: { ...none, ready_lots: 3 }, images: none },
  } as unknown as BatchCounts
  const row = show({ label: 'Research', state: 'paused' }, counts)
  expect(row).toHaveTextContent(/^Research · 3 of 5 lots · /)
  expect(row).toHaveTextContent('Paused at 3 of 5 lots')
})

test.each([
  ['not_started', 'Not started yet'],
  ['queued', 'Waiting to start'],
  ['paused', 'Paused until you resume'],
] as const)(
  'a %s stage keeps its pill but not its reason once its read is behind',
  (state, reason) => {
    const row = show({ label: 'Research', state }, undefined, [], { current: false })
    expect(row).not.toHaveTextContent(reason)
    expect(row).toHaveTextContent(WORK_STATE[state].word)
  },
)

test('a stage at work keeps its reason, which the popover’s note covers', () => {
  const row = show({ label: 'Research', state: 'working' }, undefined, [], { current: false })
  expect(row).toHaveTextContent('An agent is working on this step')
})

test('a status line older than the last status hint says it is updating', () => {
  const line = { text: 'Reading the datasheet', at: at(3) } as Session['latest_status']
  const row = show(
    { label: 'Research', state: 'working' },
    undefined,
    [{ stage: 'research', current: true, state: 'running', latest_status: line }],
    { statusCurrent: false },
  )
  expect(row).toHaveTextContent('· Updating…')
})
