import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  validate,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type SessionGroupLotDto,
  type SessionStateDto,
} from '@invimport/contracts'
import { WORK_STATE } from '#/components/ui'
import { lotStepWord, lotSteps, stepSummary } from '#/processing/lot-steps'
import { groupLots, listedSessions, lotStatus, retainedJobsSource } from '#/processing/source'
import { sessionList, sessionRow } from '#/test/agent-sessions'
import { AgentSessionTable } from '#/components/agents/AgentSessionTable'
import { SessionRowItem } from './SessionRowItem'
import { serverContinuation } from '#/test/continuation'
import { H, at, attemptHeader, history } from '#/test/session-history'
import { LotStatusPill } from './LotStatusPill'
import { ProcessingJobCard } from './ProcessingJobCard'
import { SessionDrawerHeader } from './SessionDrawerHeader'
import { SessionPageHeader } from './SessionPageHeader'

// An attempt the runner settles `resume_unavailable` leaves its job `interrupted`
// (`attemptStateFor` in the intake server), so every surface below gets that exact pair.
const lotB = '20000000-0000-4000-8000-0000000000b2'
const jobB = '30000000-0000-4000-8000-0000000000b3'

/**
 * What each surface says for an interrupted job by its session, written out by hand: one a
 * message or a fresh session continues waits for you; one that can't resume has failed.
 */
const EXPECTED = {
  interrupted: { state: 'waiting_for_you', word: 'Interrupted', waiting: 2, failed: 0 },
  resume_unavailable: { state: 'failed', word: 'Failed', waiting: 0, failed: 2 },
  // Still `interrupted`, but past the crash limit: only Start fresh continues it.
  crash_limited: { state: 'failed', word: 'Failed', waiting: 0, failed: 2 },
} as const

type Pair = keyof typeof EXPECTED

/** The session state each case's reads carry. */
const SESSION_STATE: Record<Pair, SessionStateDto> = {
  interrupted: 'interrupted',
  resume_unavailable: 'resume_unavailable',
  crash_limited: 'interrupted',
}

const batch = {
  id: H.batch,
  archived: false,
  lots: [
    { id: H.lot, label: 'Crystal', part_subject_id: null },
    { id: lotB, label: 'LED reel', part_subject_id: null },
  ],
  parts: [],
} as unknown as CaptureSnapshotDto

/** How each lot's job continues the group's session; both lots are active and unheld. */
function continuation(pair: Pair) {
  return pair === 'crash_limited'
    ? { action: 'fresh' as const, needs: [], stopped: 'crashed' as const, lot_group: true as const }
    : serverContinuation({ sessionState: SESSION_STATE[pair], attemptState: 'interrupted' })
}

/** Two lots in one group session, as `selectedJobs` reads them: both on the group's attempt. */
function snapshot(pair: Pair): ProcessingSnapshotDto {
  const sessionState = SESSION_STATE[pair]
  const job = (id: string, lot: string) => ({
    id,
    subject_id: lot,
    stage: 'research' as const,
    revision: '2',
    state: 'interrupted' as const,
    session_state: sessionState,
    continuation: continuation(pair),
    attempt_id: H.attempt,
    input_sha256: 'a'.repeat(64),
    attempt_number: '1',
    qualification: 'native_unverified' as const,
    proposals: [],
    questions: [],
  })

  const read: ProcessingSnapshotDto = {
    batch_id: H.batch,
    capture_revision: '8',
    runner_status: 'native_unverified',
    cursor: { stream_id: 'f3000000-0000-4000-8000-00000000000f', sequence: '8' },
    jobs: [job(H.job, H.lot), job(jobB, lotB)],
  }
  validate('ProcessingSnapshot', read)
  return read
}

/** A group lot as the session reads give it, each with its own job. */
function groupLot(lot: string, pair: Pair = 'interrupted'): SessionGroupLotDto {
  return {
    job_id: lot === lotB ? jobB : H.job,
    lot_id: lot,
    state: 'interrupted',
    membership: 'active',
    held: false,
    continuation: continuation(pair),
  }
}

function session(pair: Pair) {
  const read = history([], {
    attempts: [
      attemptHeader({
        state: 'interrupted',
        session_state: SESSION_STATE[pair],
        continuation: continuation(pair),
        queued_at: at(1),
        lots: [groupLot(H.lot, pair), groupLot(lotB, pair)],
      }),
    ],
  })
  validate('SessionHistory', read)
  return read.session
}

/**
 * The Agents list's row for the group, as the server gives it (`sessions.ts`): keyed to its first
 * lot's job, with the group's attempt, batch and subject, that job's continuation and its lots.
 * An interrupted session can always start fresh, as its continuation (no refusal) says.
 */
function groupRow(pair: Pair) {
  const row = sessionRow({
    attempt_id: H.attempt,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'interrupted',
    session_state: SESSION_STATE[pair],
    continuation: continuation(pair),
    start_fresh: { allowed: true },
    lots: [groupLot(H.lot, pair), groupLot(lotB, pair)],
  })
  validate('AgentSessionList', sessionList({ sessions: [row] }))
  return row
}

describe.each(Object.keys(EXPECTED) as Pair[])('an interrupted job whose session is %s', (pair) => {
  const expected = EXPECTED[pair]
  const read = snapshot(pair)

  it('reads the same on its card, the session page and the drawer', () => {
    const card = render(
      <ProcessingJobCard
        job={read.jobs[0]}
        batch={batch}
        disabled={false}
        cancel={vi.fn()}
        chooseQuestion={vi.fn()}
      />,
    )
    expect(screen.getByText(expected.word, { selector: 'span *, span' })).toBeVisible()
    card.unmount()
    const page = render(<SessionPageHeader title="Research · 2 lots" session={session(pair)} />)
    expect(
      screen.getByRole('heading', { name: 'Research · 2 lots' }).parentElement,
    ).toHaveTextContent(expected.word)
    page.unmount()
    render(<SessionDrawerHeader session={session(pair)} fullSession="#" />)
    expect(screen.getAllByText(expected.word).length).toBeGreaterThan(0)
  })

  it('reads the same in the lot table, the step summary and the step counts', () => {
    const rows = lotSteps(read.jobs, batch.lots)
    for (const row of rows) {
      expect(row.steps.research.state).toBe(expected.state)
      expect(lotStepWord(row.steps.research)).toBe(expected.word)
    }
    expect(stepSummary('research', rows, []).state).toBe(expected.state)
    const source = retainedJobsSource(
      read,
      new Map(batch.lots.map((lot) => [lot.id, lot.label])),
      new Set([H.lot, lotB]),
    )
    const research = source.steps.find((step) => step.step === 'research')!
    expect([research.waiting, research.failed]).toEqual([expected.waiting, expected.failed])
  })

  it("reads the same on each group lot's pill, from the snapshot, the history and the list", () => {
    const fromSnapshot = retainedJobsSource(
      read,
      new Map(batch.lots.map((lot) => [lot.id, lot.label])),
      new Set([H.lot, lotB]),
    ).sessions[0].lots!.map((lot) => lot.status)
    const fromHistory = [groupLot(H.lot, pair), groupLot(lotB, pair)].map((lot) =>
      lotStatus(lot, SESSION_STATE[pair]),
    )
    // The Agents list's row, with its real group lots, as Processing's session rows read it.
    const fromList = listedSessions(
      [groupRow(pair)],
      new Map(batch.lots.map((lot) => [lot.id, lot.label])),
      new Set([H.lot, lotB]),
    )[0].lots!.map((lot) => lot.status)
    expect(fromList).toHaveLength(2)
    for (const status of [...fromSnapshot, ...fromHistory, ...fromList]) {
      const pill = render(<LotStatusPill status={status} paused={false} />)
      expect(pill.container).toHaveTextContent(expected.word)
      expect(pill.container).not.toHaveTextContent(
        WORK_STATE[expected.state === 'failed' ? 'waiting_for_you' : 'failed'].word,
      )
      pill.unmount()
    }
  })

  it('reads the same on its session row, in the Agents table and in the Examine lead summary', () => {
    const subjects = new Map(batch.lots.map((lot) => [lot.id, lot.label]))
    const rowFromSnapshot = retainedJobsSource(read, subjects, new Set([H.lot, lotB])).sessions[0]
    const listRow = groupRow(pair)
    const rowFromList = listedSessions([listRow], subjects, new Set([H.lot, lotB]))[0]
    for (const row of [rowFromSnapshot, rowFromList]) {
      const item = render(<SessionRowItem session={row} paused={false} onOpen={vi.fn()} />)
      expect(item.container.querySelector(`#session-${row.jobId}-state`)).toHaveTextContent(
        expected.word,
      )
      item.unmount()
    }
    const table = render(
      <AgentSessionTable caption="Batch" names={{ title: 'Batch', subjects }} rows={[listRow]} />,
    )
    // The row's own State cell, beside its lots' pills.
    expect(within(table.getAllByRole('row')[1]).getAllByRole('cell')[1]).toHaveTextContent(
      WORK_STATE[expected.state].word,
    )
    table.unmount()
    // The batch's lead, with the continuation the server gives a lead: never `lot_group`.
    const lead = {
      ...read.jobs[0],
      id: 'a0000000-0000-4000-8000-0000000000e1',
      stage: 'examine' as const,
      subject_id: null,
      continuation:
        pair === 'crash_limited'
          ? { action: 'fresh' as const, needs: [], stopped: 'crashed' as const }
          : serverContinuation({ sessionState: SESSION_STATE[pair], attemptState: 'interrupted' }),
    }
    expect(stepSummary('examine', [], [lead]).state).toBe(expected.state)
  })

  it("never overrides a held or departed lot's own pill", () => {
    const held = render(
      <LotStatusPill
        status={lotStatus({ ...groupLot(H.lot), held: true }, SESSION_STATE[pair])}
        paused={false}
      />,
    )
    expect(held.container).toHaveTextContent('Waiting on Match')
    held.unmount()
    const left = render(
      <LotStatusPill
        status={lotStatus({ ...groupLot(H.lot), membership: 'released' }, SESSION_STATE[pair])}
        paused={false}
      />,
    )
    expect(left.container).toHaveTextContent('Left this session')
  })
})

it('a lot Match holds reads Waiting on Match from the Processing read and the history alike', () => {
  // Match holds the first lot; its continuation points to the second (`throughPeer`).
  const read = snapshot('interrupted')
  read.jobs[0] = {
    ...read.jobs[0],
    continuation: {
      action: 'message',
      needs: [],
      lot: { standing: 'held', via: { job_id: jobB, lot_id: lotB } },
    },
  }
  validate('ProcessingSnapshot', read)
  const [fromSnapshot] = retainedJobsSource(
    read,
    new Map(batch.lots.map((lot) => [lot.id, lot.label])),
    new Set([H.lot, lotB]),
  ).sessions[0].lots!.map((lot) => lot.status)
  const fromHistory = lotStatus({ ...groupLot(H.lot), held: true }, 'interrupted')
  for (const status of [fromSnapshot, fromHistory]) {
    const pill = render(<LotStatusPill status={status} paused={false} />)
    expect(pill.container).toHaveTextContent('Waiting on Match')
    pill.unmount()
  }
  render(
    <ProcessingJobCard
      job={read.jobs[0]}
      batch={batch}
      disabled={false}
      cancel={vi.fn()}
      chooseQuestion={vi.fn()}
    />,
  )
  expect(screen.getByText(/Match holds this lot/)).toBeVisible()
})

it('a lot Match holds in a crash-limited group reads Waiting on Match from the snapshot, the list and the history', () => {
  // As the server gives them (the PG test "a Match-held lot of a crash-limited group reads Waiting
  // on Match from every view" checks each): Start fresh on each lot, refused for the lot Match
  // holds, whose standing sits beside it; the unheld lot can start fresh.
  const peerStop = {
    action: 'fresh' as const,
    needs: [],
    stopped: 'crashed' as const,
    lot_group: true as const,
  }
  const heldStop = {
    ...peerStop,
    fresh_refusal: 'match_waiting' as const,
    lot: { standing: 'held' as const, via: null },
  }
  const heldLot: SessionGroupLotDto = {
    ...groupLot(H.lot, 'crash_limited'),
    held: true,
    continuation: heldStop,
  }
  const peerLot: SessionGroupLotDto = { ...groupLot(lotB, 'crash_limited'), continuation: peerStop }
  const subjects = new Map(batch.lots.map((lot) => [lot.id, lot.label]))
  const live = new Set([H.lot, lotB])
  const read = snapshot('crash_limited')
  read.jobs = read.jobs.map((job) => ({
    ...job,
    continuation: job.subject_id === H.lot ? heldStop : peerStop,
  }))
  validate('ProcessingSnapshot', read)
  const fromSnapshot = retainedJobsSource(read, subjects, live).sessions[0].lots!
  // The Agents row is keyed to the group's unheld lot, as the server picks it, with its job's
  // continuation; the held continuation is only on the held member.
  const row = sessionRow({
    attempt_id: H.attempt,
    batch_id: H.batch,
    job_id: jobB,
    subject_id: lotB,
    state: 'interrupted',
    session_state: 'interrupted',
    continuation: peerStop,
    start_fresh: { allowed: true },
    lots: [heldLot, peerLot],
  })
  validate('AgentSessionList', sessionList({ sessions: [row] }))
  const fromList = listedSessions([row], subjects, live)[0].lots!
  // The held lot's history, through the history's own adapter: its Start fresh is refused while
  // Match holds it, as its continuation says.
  const historyRead = history([], {
    startFresh: { allowed: false, reason: 'match_waiting' },
    attempts: [
      attemptHeader({
        state: 'interrupted',
        session_state: 'interrupted',
        continuation: heldStop,
        queued_at: at(1),
        lots: [heldLot, peerLot],
      }),
    ],
  })
  validate('SessionHistory', historyRead)
  const fromHistory = groupLots(historyRead.session.attempts[0], (id) => subjects.get(id!) ?? '')!
  for (const lots of [fromSnapshot, fromList, fromHistory]) {
    const byLot = new Map(lots.map((lot) => [lot.lotId, lot.status]))
    const held = render(<LotStatusPill status={byLot.get(H.lot)!} paused={false} />)
    expect(held.container).toHaveTextContent('Waiting on Match')
    held.unmount()
    const peer = render(<LotStatusPill status={byLot.get(lotB)!} paused={false} />)
    expect(peer.container).toHaveTextContent('Failed')
    peer.unmount()
  }
})
