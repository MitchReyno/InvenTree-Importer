import { render, screen } from '@testing-library/react'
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
import { lotStatus, retainedJobsSource } from '#/processing/source'
import { continuationFor } from '@invimport/contracts/testing'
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
} as const

type Pair = keyof typeof EXPECTED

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
function continuation(sessionState: SessionStateDto) {
  return continuationFor({
    session_state: sessionState,
    attempt_state: 'interrupted',
    current: true,
  })
}

/** Two lots in one group session, as `selectedJobs` reads them: both on the group's attempt. */
function snapshot(sessionState: SessionStateDto): ProcessingSnapshotDto {
  const job = (id: string, lot: string) => ({
    id,
    subject_id: lot,
    stage: 'research' as const,
    revision: '2',
    state: 'interrupted' as const,
    session_state: sessionState,
    continuation: continuation(sessionState),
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
function groupLot(lot: string, sessionState: SessionStateDto = 'interrupted'): SessionGroupLotDto {
  return {
    job_id: lot === lotB ? jobB : H.job,
    lot_id: lot,
    state: 'interrupted',
    membership: 'active',
    held: false,
    continuation: continuation(sessionState),
  }
}

/**
 * A group lot with the standing the server names on its continuation (`viewerStanding`), beside
 * the retained membership or Match hold it comes from. A lot a session can message names the
 * group's other lot as the one that takes its messages.
 */
function standingLot(
  lot: string,
  sessionState: SessionStateDto,
  standing: { held: true } | { membership: 'released' },
): SessionGroupLotDto {
  const base = groupLot(lot, sessionState)
  const own = base.continuation!
  const via = own.action === 'message' ? { job_id: jobB, lot_id: lotB } : null
  return 'held' in standing
    ? { ...base, held: true, continuation: { ...own, lot: { standing: 'held', via } } }
    : {
        ...base,
        membership: 'released',
        continuation: { ...own, lot: { standing: 'departed', departure: 'released', via } },
      }
}

function session(sessionState: SessionStateDto) {
  const read = history([], {
    attempts: [
      attemptHeader({
        state: 'interrupted',
        session_state: sessionState,
        queued_at: at(1),
        lots: [groupLot(H.lot, sessionState), groupLot(lotB, sessionState)],
      }),
    ],
  })
  validate('SessionHistory', read)
  return read.session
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
      lotStatus(lot, pair),
    )
    for (const status of [...fromSnapshot, ...fromHistory]) {
      const pill = render(<LotStatusPill status={status} paused={false} />)
      expect(pill.container).toHaveTextContent(expected.word)
      expect(pill.container).not.toHaveTextContent(
        WORK_STATE[expected.state === 'failed' ? 'waiting_for_you' : 'failed'].word,
      )
      pill.unmount()
    }
  })

  it("never overrides a held or departed lot's own pill", () => {
    const held = render(
      <LotStatusPill
        status={lotStatus(standingLot(H.lot, pair, { held: true }), pair)}
        paused={false}
      />,
    )
    expect(held.container).toHaveTextContent('Waiting on Match')
    held.unmount()
    const left = render(
      <LotStatusPill
        status={lotStatus(standingLot(H.lot, pair, { membership: 'released' }), pair)}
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
  const fromHistory = lotStatus(standingLot(H.lot, 'interrupted', { held: true }), 'interrupted')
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
