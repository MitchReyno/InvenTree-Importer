import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  validate,
  type AgentSessionListDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { WORK_STATE } from '#/components/ui'
import { AgentSessionTable } from '#/components/agents/AgentSessionTable'
import { lotStepWord, lotSteps, stepSummary } from '#/processing/lot-steps'
import { groupLots, listedSessions, retainedJobsSource, shownLots } from '#/processing/source'
import groupInterrupted from '#/test/fixtures/sessions/group-interrupted.json'
import groupResumeUnavailable from '#/test/fixtures/sessions/group-resume_unavailable.json'
import groupCrashLimited from '#/test/fixtures/sessions/group-crash-limited.json'
import groupCrashLimitedHeld from '#/test/fixtures/sessions/group-crash-limited-held.json'
import groupCrashLimitedHeldAlone from '#/test/fixtures/sessions/group-crash-limited-held-alone.json'
import leadInterrupted from '#/test/fixtures/sessions/lead-interrupted.json'
import leadCrashLimited from '#/test/fixtures/sessions/lead-crash-limited.json'
import standingCrashLimited from '#/test/fixtures/sessions/group-standing-crash_limited.json'
import standingResumeUnavailable from '#/test/fixtures/sessions/group-standing-resume_unavailable.json'
import standingInterrupted from '#/test/fixtures/sessions/group-standing-interrupted.json'
import standingActive from '#/test/fixtures/sessions/group-standing-active.json'
import standingCrashLimitedArchived from '#/test/fixtures/sessions/group-standing-crash_limited-archived.json'
import standingResumeUnavailableArchived from '#/test/fixtures/sessions/group-standing-resume_unavailable-archived.json'
import standingInterruptedArchived from '#/test/fixtures/sessions/group-standing-interrupted-archived.json'
import standingActiveArchived from '#/test/fixtures/sessions/group-standing-active-archived.json'
import { LotStatusPill } from './LotStatusPill'
import { ProcessingJobCard } from './ProcessingJobCard'
import { SessionDrawerHeader } from './SessionDrawerHeader'
import { SessionPageHeader } from './SessionPageHeader'
import { SessionRowItem } from './SessionRowItem'

/**
 * Every surface's word for an interrupted session, read from responses this server produced: the
 * fixtures under `src/test/fixtures/sessions/` are captured by the intake server's PG tests
 * (`session-continuation-groups.integration.test.ts`, `session-lot-standing.integration.test.ts` and
 * `session-crash-wakes.integration.test.ts`), which fail when they drift. One a message continues waits for you; one that can't resume, or only Start fresh
 * continues after its crash limit, has failed.
 */
type Captured = {
  ids: { batch: string; attempt: string; view: string; held?: string; cancelled?: string }
  batch: unknown
  processing: unknown
  list: unknown
  history: unknown
}

const GROUPS = {
  interrupted: { fixture: groupInterrupted, state: 'waiting_for_you', word: 'Interrupted' },
  resume_unavailable: { fixture: groupResumeUnavailable, state: 'failed', word: 'Failed' },
  crash_limited: { fixture: groupCrashLimited, state: 'failed', word: 'Failed' },
} as const

/** A captured group's reads, validated as the client validates them. */
function reads(captured: Captured) {
  const processing = captured.processing as ProcessingSnapshotDto
  const list = captured.list as AgentSessionListDto
  const history = captured.history as SessionHistoryDto
  validate('ProcessingSnapshot', processing)
  validate('AgentSessionList', list)
  validate('SessionHistory', history)
  const batch = captured.batch as CaptureSnapshotDto
  const subjects = new Map(batch.lots.map((lot) => [lot.id, lot.label]))
  const live = new Set(batch.lots.map((lot) => lot.id))
  const research = processing.jobs.filter(
    (job) => job.stage === 'research' && job.attempt_id === captured.ids.attempt,
  )
  const row = list.sessions.find((session) => session.attempt_id === captured.ids.attempt)!
  const attempt = history.session.attempts.find((item) => item.id === captured.ids.attempt)!
  return { processing, list, history, batch, subjects, live, research, row, attempt }
}

/** The group's lots, sorted: the lots of the research jobs its attempt holds in the Processing read. */
function groupLotIds(read: ReturnType<typeof reads>) {
  const ids = read.research.map((job) => job.subject_id!).sort()
  expect(new Set(ids).size).toBe(ids.length)
  return ids
}

describe.each(Object.keys(GROUPS) as (keyof typeof GROUPS)[])(
  'a group whose session is %s, as the server reads it',
  (name) => {
    const expected = GROUPS[name]
    const read = reads(expected.fixture as Captured)

    it('reads the same on its card, the session page and the drawer', () => {
      const view = read.processing.jobs.find((job) => job.id === expected.fixture.ids.view)!
      const card = render(
        <ProcessingJobCard
          job={view}
          batch={read.batch}
          disabled={false}
          cancel={vi.fn()}
          chooseQuestion={vi.fn()}
        />,
      )
      expect(screen.getByText(expected.word, { selector: 'span *, span' })).toBeVisible()
      card.unmount()
      const page = render(<SessionPageHeader title="Research" session={read.history.session} />)
      expect(screen.getByRole('heading', { name: 'Research' }).parentElement).toHaveTextContent(
        expected.word,
      )
      page.unmount()
      render(<SessionDrawerHeader session={read.history.session} fullSession="#" />)
      expect(screen.getAllByText(expected.word).length).toBeGreaterThan(0)
    })

    it('reads the same in the lot table, the step summary and the step counts', () => {
      const rows = lotSteps(read.processing.jobs, read.batch.lots)
      const researched = rows.filter((row) =>
        read.research.some((job) => job.subject_id === row.lotId),
      )
      expect(researched).toHaveLength(read.research.length)
      for (const row of researched) {
        expect(row.steps.research.state).toBe(expected.state)
        expect(lotStepWord(row.steps.research)).toBe(expected.word)
      }
      expect(stepSummary('research', rows, []).state).toBe(expected.state)
      const step = retainedJobsSource(read.processing, read.subjects, read.live).steps.find(
        (item) => item.step === 'research',
      )!
      const count = read.research.length
      expect([step.waiting, step.failed]).toEqual(
        expected.state === 'failed' ? [0, count] : [count, 0],
      )
    })

    it("reads the same on each group lot's pill, from the Processing read, the list and the history", () => {
      const fromSnapshot = retainedJobsSource(
        read.processing,
        read.subjects,
        read.live,
      ).sessions.find((session) => session.attemptId === expected.fixture.ids.attempt)!.lots!
      const fromList = listedSessions([read.row], read.subjects, read.live)[0].lots!
      const fromHistory = groupLots(read.attempt, (id) => read.subjects.get(id!) ?? '')!
      for (const lots of [fromSnapshot, fromList, fromHistory]) {
        // Exactly the group's lots, each once, before any pill.
        expect(lots.map((lot) => lot.lotId).sort()).toEqual(groupLotIds(read))
        for (const lot of lots) {
          const pill = render(<LotStatusPill status={lot.status} paused={false} />)
          expect(pill.container).toHaveTextContent(expected.word)
          pill.unmount()
        }
      }
    })

    it('reads the same on its session row and in the Agents table', () => {
      const fromSnapshot = retainedJobsSource(
        read.processing,
        read.subjects,
        read.live,
      ).sessions.find((session) => session.attemptId === expected.fixture.ids.attempt)!
      const fromList = listedSessions([read.row], read.subjects, read.live)[0]
      for (const row of [fromSnapshot, fromList]) {
        const item = render(<SessionRowItem session={row} paused={false} onOpen={vi.fn()} />)
        expect(item.container.querySelector(`#session-${row.jobId}-state`)).toHaveTextContent(
          expected.word,
        )
        item.unmount()
      }
      render(
        <AgentSessionTable
          caption="Batch"
          names={{ title: 'Batch', subjects: read.subjects }}
          rows={[read.row]}
        />,
      )
      // The row's own State cell, beside its lots' pills.
      expect(within(screen.getAllByRole('row')[1]).getAllByRole('cell')[1]).toHaveTextContent(
        WORK_STATE[expected.state].word,
      )
    })
  },
)

it('a lot Match holds in a crash-limited group reads Waiting on Match in every view, and its peers Failed', () => {
  const captured = groupCrashLimitedHeld as Captured
  const read = reads(captured)
  const heldJob = captured.ids.held!
  const heldLot = read.processing.jobs.find((job) => job.id === heldJob)!.subject_id!
  const views = [
    retainedJobsSource(read.processing, read.subjects, read.live).sessions.find(
      (session) => session.attemptId === captured.ids.attempt,
    )!.lots!,
    listedSessions([read.row], read.subjects, read.live)[0].lots!,
    groupLots(read.attempt, (id) => read.subjects.get(id!) ?? '')!,
  ]
  for (const lots of views) {
    // Exactly the group's lots, the held one included, each once.
    expect(lots.map((lot) => lot.lotId).sort()).toEqual(groupLotIds(read))
    expect(lots.map((lot) => lot.lotId)).toContain(heldLot)
    for (const lot of lots) {
      const pill = render(<LotStatusPill status={lot.status} paused={false} />)
      expect(pill.container).toHaveTextContent(
        lot.lotId === heldLot ? 'Waiting on Match' : 'Failed',
      )
      pill.unmount()
    }
  }
  // The held lot's own history refuses Start fresh while Match holds it.
  expect(read.history.session.start_fresh).toEqual({ allowed: false, reason: 'match_waiting' })
})

it('a held lot left alone on a crash-limited group, after its peers start fresh, keeps Waiting on Match in every view', () => {
  const captured = groupCrashLimitedHeldAlone as Captured
  const read = reads(captured)
  const heldLot = read.processing.jobs.find((job) => job.id === captured.ids.held)!.subject_id!
  // The held lot is the only current job on the old attempt; its peers' jobs moved on.
  expect(groupLotIds(read)).toEqual([heldLot])
  const views = {
    snapshot: retainedJobsSource(read.processing, read.subjects, read.live).sessions.find(
      (session) => session.attemptId === captured.ids.attempt,
    )!.lots,
    list: listedSessions([read.row], read.subjects, read.live)[0].lots,
    history: groupLots(read.attempt, (id) => read.subjects.get(id!) ?? ''),
  }
  for (const [view, lots] of Object.entries(views)) {
    const shown = shownLots(lots)
    expect(shown, view).toBeDefined()
    for (const lot of shown!) {
      const pill = render(<LotStatusPill status={lot.status} paused={false} />)
      // The peers that started fresh are listed as having left; the held lot keeps its standing.
      expect(pill.container, `${view} ${lot.lotId}`).toHaveTextContent(
        lot.lotId === heldLot ? 'Waiting on Match' : 'Left this session',
      )
      pill.unmount()
    }
    expect(
      shown!.map((lot) => lot.lotId),
      view,
    ).toContain(heldLot)
  }
})

/**
 * A captured read as a server before read level 3 sends it: no lot names how it left, and only a
 * session a message or the queue continues names a lot's standing (`lot` on `message`, `queued`
 * and `none`).
 */
function fromOlderServer(captured: Captured): Captured {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(strip)
    }
    if (value === null || typeof value !== 'object') {
      return value
    }
    const entries = Object.entries(value).map(([key, item]) => [key, strip(item)] as const)
    const object = Object.fromEntries(entries) as Record<string, unknown>
    if (typeof object.action === 'string' && 'needs' in object) {
      const lot = object.lot as Record<string, unknown> | undefined
      if (lot && ['message', 'queued', 'none'].includes(object.action)) {
        const { departure: _departure, ...older } = lot
        object.lot = older
      } else {
        delete object.lot
      }
    }
    return object
  }

  return strip(captured) as Captured
}

describe.each([
  ['resume_unavailable', standingResumeUnavailable, true],
  ['interrupted', standingInterrupted, false],
  ['active', standingActive, false],
] as const)(
  'a live group whose session is %s, read from a server before read level 3',
  (_, fixture, fresh) => {
    it('reads the cancelled lot Cancelled, and each lot alike, in every view', () => {
      const captured = fromOlderServer(fixture as Captured)
      const read = reads(captured)
      const cancelledLot = read.processing.jobs.find(
        (job) => job.id === captured.ids.cancelled,
      )!.subject_id!
      const words = [
        retainedJobsSource(read.processing, read.subjects, read.live).sessions.find(
          (session) => session.attemptId === captured.ids.attempt,
        )!.lots!,
        listedSessions([read.row], read.subjects, read.live)[0].lots!,
        groupLots(read.attempt, (id) => read.subjects.get(id!) ?? '')!,
      ].map((lots) =>
        Object.fromEntries(
          lots.map((lot) => {
            const pill = render(<LotStatusPill status={lot.status} paused={false} />)
            const text = pill.container.textContent
            pill.unmount()
            return [lot.lotId, text]
          }),
        ),
      )
      // The list and the history name the cancelled lot from its retained membership, as those
      // builds did. The Processing read has none, so it names the lot only where the continuation
      // does (`queued` here); with `fresh` it reads the lot's own job, as those builds did.
      expect(words[1][cancelledLot]).toContain('Cancelled')
      expect(words[2], 'the history against the list').toEqual(words[1])
      if (fresh) {
        expect(words[0][cancelledLot]).toContain('Not started')
      } else {
        expect(words[0], 'the Processing read against the list').toEqual(words[1])
      }
    })
  },
)

// Captured by `session-lot-standing.integration.test.ts`: a group with a lot it reads, one cancelled out of it
// and one Match holds, for each outcome its session can have while those lots stay in it, in a live
// batch and in an archived one (whose jobs the Processing read shows as superseded).
describe.each([
  ['crash-limited', standingCrashLimited, false],
  ['resume_unavailable', standingResumeUnavailable, false],
  ['interrupted', standingInterrupted, false],
  ['active', standingActive, false],
  ['crash-limited, in an archived batch', standingCrashLimitedArchived, true],
  ['resume_unavailable, in an archived batch', standingResumeUnavailableArchived, true],
  ['interrupted, in an archived batch', standingInterruptedArchived, true],
  ['active, in an archived batch', standingActiveArchived, true],
] as const)(
  'a group whose session is %s, with a cancelled lot and a held one',
  (_, fixture, archived) => {
    it("reads each lot's pill the same from the Processing read, the list and the history", () => {
      const captured = fixture as Captured
      const read = reads(captured)

      const lotOf = (jobId: string) =>
        read.processing.jobs.find((job) => job.id === jobId)!.subject_id!

      const cancelledLot = lotOf(captured.ids.cancelled!)
      const heldLot = lotOf(captured.ids.held!)
      const views = {
        snapshot: retainedJobsSource(read.processing, read.subjects, read.live).sessions.find(
          (session) => session.attemptId === captured.ids.attempt,
        )!.lots!,
        list: listedSessions([read.row], read.subjects, read.live)[0].lots!,
        history: groupLots(read.attempt, (id) => read.subjects.get(id!) ?? '')!,
      }
      const pills = Object.fromEntries(
        Object.entries(views).map(([view, lots]) => {
          // Exactly the group's lots, each once, before any pill.
          expect(lots.map((lot) => lot.lotId).sort(), view).toEqual(groupLotIds(read))
          const words = lots.map((lot) => {
            const pill = render(<LotStatusPill status={lot.status} paused={false} />)
            const text = pill.container.textContent
            pill.unmount()
            return [lot.lotId, text] as const
          })
          return [view, Object.fromEntries(words)]
        }),
      )

      // In an archived batch only the lots with a standing are compared: the lot the session reads
      // shows its own job's state, which the Processing read gives as superseded there.
      const compared = (view: Record<string, string | null>) =>
        archived ? { [cancelledLot]: view[cancelledLot], [heldLot]: view[heldLot] } : view

      expect(compared(pills.list), 'the list against the Processing read').toEqual(
        compared(pills.snapshot),
      )
      expect(compared(pills.history), 'the history against the Processing read').toEqual(
        compared(pills.snapshot),
      )
      expect(pills.snapshot[cancelledLot]).toContain('Cancelled')
      expect(pills.snapshot[heldLot]).toContain('Waiting on Match')
    })
  },
)

describe.each([
  ['interrupted', leadInterrupted, 'waiting_for_you'],
  ['crash-limited', leadCrashLimited, 'failed'],
] as const)('an Examine lead that is %s, as the server reads it', (_, captured, state) => {
  it('reads the same in the Examine summary and the Agents table', () => {
    const processing = captured.processing as ProcessingSnapshotDto
    const list = captured.list as AgentSessionListDto
    validate('ProcessingSnapshot', processing)
    validate('AgentSessionList', list)
    const examine = processing.jobs.filter((job) => job.stage === 'examine')
    expect(stepSummary('examine', [], examine).state).toBe(state)
    const row = list.sessions.find((session) => session.attempt_id === captured.ids.attempt)!
    render(
      <AgentSessionTable
        caption="Batch"
        names={{ title: 'Batch', subjects: new Map() }}
        rows={[row]}
      />,
    )
    expect(within(screen.getAllByRole('row')[1]).getAllByRole('cell')[1]).toHaveTextContent(
      WORK_STATE[state].word,
    )
  })
})
