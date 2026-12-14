import {
  interruptedCannotResume,
  oldestQuestionFirst,
  questionView,
  type AgentSessionDto,
  type ContinuationStop,
  type ProcessingJobDto,
  type ProcessingSnapshotDto,
  type SessionFailureSummaryDto,
  type SessionGroupLotDto,
  type SessionHistoryAttemptDto,
  type SessionContinuationDto,
  type SessionLotDeparture,
  type SessionStateDto,
} from '@invimport/contracts'
import { sessionAwareState } from '#/header/workSegments'
import { earlierFromList, type EarlierAttempt } from '#/agents/session-list'
import { assumptionLine, questionKindLabel, stepKinds } from './question-summary'
import { processingStepFor } from '#/navigation/batch-route'

type Job = ProcessingSnapshotDto['jobs'][number]

export type WorkStep = 'examine' | 'research' | 'images' | 'inventory'

export const WORK_STEPS: { step: WorkStep; label: string }[] = [
  { step: 'examine', label: 'Examine' },
  { step: 'research', label: 'Research' },
  { step: 'images', label: 'Images' },
  { step: 'inventory', label: 'Inventory' },
]

/**
 * Retained step state in counts; Processing never reduces it to one percentage. `waiting` jobs
 * wait for the operator and `queued` ones for a slot, as the header read counts them; `readyLots`
 * are the live lots with a ready job at the step, of the batch's `lots`.
 */
export type StepProgress = {
  step: WorkStep
  label: string
  jobs: number
  queued: number
  running: number
  waiting: number
  ready: number
  failed: number
  questions: number
  readyLots: number
  lots: number
}

export type SourceQuestion = {
  id: string
  jobId: string
  step: WorkStep
  subject: string
  /** A stepped question's title, or a one-step question's prompt. */
  title: string
  /** "3 steps", "choose one of 2", "a number" or "in words". */
  kind: string
  /** The agent's assumptions, one per step where it recorded one. */
  assumption: string | null
  /** The active lot the question is about, which Review can open. */
  lotId: string | null
}

export type SourceSession = {
  jobId: string
  step: WorkStep
  subject: string
  /** The active lot the session works on; null for the Examine lead session. */
  lotId: string | null
  state: NonNullable<Job['session_state']>
  /** How the session continues, so a pill reads a crash-limited one as failed (`sessionAwareState`). */
  continuation?: ContinuationStop
  /** The session's newest status line, if it has posted one. */
  status: string | null
  /** From the session list only: the current attempt's failure and the attempts before it. */
  failure?: SessionFailureSummaryDto
  earlier?: { count: number; attempts: readonly EarlierAttempt[] }
  /** The current attempt, whose failure details can be read. */
  attemptId?: string
  /** A row from the Processing read alone, which doesn't carry the failure's cause. */
  failureUnread?: boolean
  /** A lot group's lots, in the order they joined; absent for a session of one job. */
  lots?: SessionLot[]
}

/** A lot a session serves, with its status from the lot's own job. */
export type SessionLot = {
  lotId: string
  label: string
  status: SessionLotStatus
}

/**
 * Where a lot stands in its session: working as its job says, held by Match while the session
 * works on its other lots, or gone from the session.
 */
export type SessionLotStatus =
  | {
      kind: 'job'
      state: Job['state']
      /** The session the lot is in, so an attempt that can't resume reads as failed. */
      sessionState?: SessionStateDto | null
      /** How the session continues from this lot, so a crash-limited one reads as failed too. */
      continuation?: ContinuationStop | null
    }
  | { kind: 'held' }
  | { kind: 'left'; how: SessionLotDeparture }

/**
 * The jobs' questions asked in the given sessions, each job keeping only those. A session view
 * shows what its attempts asked, whichever lot's job holds it and whichever lot routed to it.
 */
export function questionsInSessions(
  jobs: readonly ProcessingJobDto[],
  attemptIds: ReadonlySet<string>,
): ProcessingJobDto[] {
  return jobs
    .map((job) => ({
      ...job,
      questions: job.questions.filter((question) => attemptIds.has(question.attempt_id)),
    }))
    .filter((job) => job.questions.length > 0)
}

/** The lots a row lists: a group's, or a lone lot's while it has a standing (held or left), which its title can't say. */
export function shownLots(lots: readonly SessionLot[] | undefined) {
  return lots && (lots.length > 1 || lots.some((lot) => lot.status.kind !== 'job'))
    ? lots
    : undefined
}

/** A session row's subject: its one lot, or how many lots its group serves. */
export function sessionSubject(lots: readonly SessionLot[] | undefined, own: string) {
  return lots && lots.length > 1 ? `${lots.length} lots` : own
}

export type LotStatus = { step: WorkStep; text: string; state: SourceSession['state'] }

/** What Processing presents from retained jobs, with session state and status lines. */
export type ProcessingSource = {
  steps: StepProgress[]
  questions: SourceQuestion[]
  sessions: SourceSession[]
  /** The batch's Examine lead session. */
  lead: SourceSession | null
  jobsOn: (step: WorkStep) => Job[]
  /** The batch's agents are paused, so queued sessions read Paused. */
  paused?: boolean
}

// An interrupted job waits for the operator's message or fresh session, as `workState` reads it.
const WAITING = new Set(['waiting_for_user', 'waiting_for_login', 'interrupted'])
const QUEUED = new Set(['unclaimed', 'queued', 'waiting_for_capacity'])
const FAILED = new Set(['failed', 'resume_unavailable'])

function workStep(job: Job): WorkStep {
  const step = processingStepFor(job.stage)
  return step === 'overview' ? 'examine' : step
}

/** Sessions that will not read another message; Processing offers a fresh one instead. */
export const ENDED_SESSIONS: ReadonlySet<string> = new Set([
  'cancelled',
  'cancelling',
  'failed',
  'resume_unavailable',
])

/**
 * Whether a job's session will not read another message: an ended state, or an interrupted session
 * only Start fresh continues after its crash limit (`interruptedCannotResume`).
 */
export function sessionEnded(job: {
  session_state?: string | null | undefined
  continuation?: ContinuationStop | undefined
}) {
  return (
    !!job.session_state &&
    (ENDED_SESSIONS.has(job.session_state) ||
      (job.session_state === 'interrupted' &&
        interruptedCannotResume(job.session_state, job.continuation)))
  )
}

/** The batch's Examine lead job: the batch-level Examine job that runs as a session. */
export function examineLead(snapshot: Pick<ProcessingSnapshotDto, 'jobs'>) {
  return (
    snapshot.jobs.find(
      (job) => job.stage === 'examine' && job.subject_id === null && job.session_state,
    ) ?? null
  )
}

/** Each subject's newest status line across its live session jobs: finished or ended ones are history. */
export function subjectStatuses(snapshot: Pick<ProcessingSnapshotDto, 'jobs'>) {
  const newest = new Map<string, Job>()
  for (const job of snapshot.jobs) {
    if (
      job.subject_id === null ||
      !job.session_state ||
      job.session_state === 'finished' ||
      sessionEnded(job) ||
      !job.latest_status
    ) {
      continue
    }
    const known = newest.get(job.subject_id)
    if (!known || job.latest_status.at > known.latest_status!.at) {
      newest.set(job.subject_id, job)
    }
  }
  return new Map<string, LotStatus>(
    [...newest].map(([subjectId, job]) => [
      subjectId,
      { step: workStep(job), text: job.latest_status!.text, state: job.session_state! },
    ]),
  )
}

export function retainedJobsSource(
  snapshot: ProcessingSnapshotDto,
  subjects: ReadonlyMap<string, string>,
  activeLotIds: ReadonlySet<string> = new Set(),
  /** Their jobs stay listed as history but leave the step counts, so a step can reach done. */
  retiredLotIds: ReadonlySet<string> = new Set(),
): ProcessingSource {
  const subject = (job: Job) =>
    job.subject_id === null ? 'Whole batch' : (subjects.get(job.subject_id) ?? 'Unknown subject')

  const jobsOn = (step: WorkStep) => snapshot.jobs.filter((job) => workStep(job) === step)

  // Oldest first across jobs, as Needs you lists them.
  const questions = snapshot.jobs
    .flatMap((job) =>
      job.questions
        .filter((question) => question.state === 'open')
        .map((question) => ({ job, question })),
    )
    .sort((a, b) => oldestQuestionFirst(a.question, b.question))
    .map(({ job, question }) => {
      // The Examine lead session can ask about the whole batch.
      const about = question.subject_id
      const view = questionView(question)
      return {
        id: question.id,
        jobId: job.id,
        step: workStep(job),
        subject: about === null ? 'Whole batch' : (subjects.get(about) ?? subject(job)),
        title: view.title,
        kind: questionKindLabel(stepKinds(view.steps)),
        assumption: assumptionLine(view.steps.map((step) => step.assumption)),
        lotId: about !== null && activeLotIds.has(about) ? about : null,
      }
    })

  const sessions: SourceSession[] = sessionJobs(snapshot.jobs).map((members) => {
    const [job] = members
    // A group's lots share its attempt; each lot's continuation says whether it reads it now. A
    // lot left alone on it still shows the standing its continuation names.
    const lots =
      members.length > 1 || members.some((member) => member.continuation?.lot)
        ? members.flatMap((member) =>
            member.subject_id === null
              ? []
              : [
                  {
                    lotId: member.subject_id,
                    label: subject(member),
                    status: snapshotLotStatus(member, job.session_state),
                  },
                ],
          )
        : undefined
    return {
      jobId: job.id,
      attemptId: job.attempt_id,
      // The Processing read carries no failure summary; the session list does.
      failureUnread: true,
      step: workStep(job),
      subject: sessionSubject(lots, subject(job)),
      lotId: job.subject_id !== null && activeLotIds.has(job.subject_id) ? job.subject_id : null,
      state: job.session_state,
      ...(job.continuation ? { continuation: job.continuation } : {}),
      status: job.latest_status?.text ?? null,
      ...(lots ? { lots } : {}),
    }
  })

  return {
    steps: WORK_STEPS.map(({ step, label }) => {
      const jobs = jobsOn(step).filter(
        (job) => job.subject_id === null || !retiredLotIds.has(job.subject_id),
      )

      const count = (match: (job: Job) => boolean) => jobs.filter(match).length

      const readyLots = new Set(
        jobs
          .filter((job) => job.state === 'ready')
          .map((job) => job.subject_id)
          .filter((subject) => subject !== null && activeLotIds.has(subject)),
      )

      return {
        step,
        label,
        jobs: jobs.length,
        queued: count((job) => QUEUED.has(job.state)),
        running: count((job) => job.state === 'running'),
        // TODO(#558): a parked group member counts as waiting here; read its `parked`.
        waiting: count((job) =>
          WAITING.has(sessionAwareState(job.state, job.session_state, job.continuation)),
        ),
        ready: count((job) => job.state === 'ready'),
        failed: count((job) =>
          FAILED.has(sessionAwareState(job.state, job.session_state, job.continuation)),
        ),
        questions: questions.filter((question) => question.step === step).length,
        readyLots: readyLots.size,
        lots: activeLotIds.size,
      }
    }),
    questions,
    sessions,
    lead: sessions.find((session) => session.jobId === examineLead(snapshot)?.id) ?? null,
    jobsOn,
    paused: snapshot.paused === true,
  }
}

/**
 * The session jobs, a lot group's together: its lots' jobs share their current attempt, which
 * only a Research or Images group gives more than one job.
 */
type SessionJob = Job & { session_state: NonNullable<Job['session_state']> }

function hasSession(job: Job): job is SessionJob {
  return job.session_state !== undefined
}

function sessionJobs(jobs: readonly Job[]) {
  const byAttempt = new Map<string, SessionJob[]>()
  const sessions: SessionJob[][] = []
  for (const job of jobs) {
    if (!hasSession(job)) {
      continue
    }
    const grouped = job.attempt_id === undefined ? undefined : byAttempt.get(job.attempt_id)
    if (grouped) {
      grouped.push(job)
      continue
    }
    const members = [job]
    sessions.push(members)
    if (job.attempt_id !== undefined) {
      byAttempt.set(job.attempt_id, members)
    }
  }
  return sessions
}

/** A listed group's lots, labelled from the row's display data or the batch's subjects. */
export function listedLots(
  row: AgentSessionDto,
  subjects: ReadonlyMap<string, string>,
): SessionLot[] | undefined {
  return row.lots?.map((lot) => ({
    lotId: lot.lot_id,
    label: lot.label ?? subjects.get(lot.lot_id) ?? 'Unknown subject',
    status: lotStatus(lot, row.session_state),
  }))
}

/** An attempt's lots when it serves a lot group, labelled from the batch. */
export function groupLots(
  attempt: SessionHistoryAttemptDto | undefined,
  subjectLabel: (id: string | null) => string,
): SessionLot[] | undefined {
  return attempt?.lots?.map((lot) => ({
    lotId: lot.lot_id,
    label: subjectLabel(lot.lot_id),
    status: lotStatus(lot, attempt.session_state ?? null),
  }))
}

/** What a view knows of one group lot: the server's continuation, and what it retained. */
type LotFacts = {
  continuation: (ContinuationStop & { lot?: SessionContinuationDto['lot'] }) | undefined
  state: Job['state']
  sessionState: SessionStateDto | null | undefined
  /** The lot's membership and Match hold, where the payload carries them (the list and history). */
  retained?: { membership: SessionGroupLotDto['membership']; held: boolean }
}

const LEFT_BY_JOB: Partial<Record<Job['state'], SessionLotDeparture>> = {
  cancelled: 'cancelled',
  failed: 'failed',
  ready: 'finished',
}

/**
 * A lot's outcome from what its payload retained, for the reads the server names no standing on:
 * a lot whose continuation is `replaced` or `history` (an earlier attempt's lots, in the
 * history), and a read from a server before level 3, which names a standing only with
 * `message`, `queued` and `none`, and no departure. Its labels are those builds': the retained
 * membership and hold where the payload has them (the list and history), else the job's state.
 * A level-3 server names every current held or departed lot's standing, so for its current reads
 * this only ever returns the lot's job.
 */
function retainedOutcome(lot: LotFacts, departed: boolean): SessionLotStatus | null {
  const membership = lot.retained?.membership
  if (membership && membership !== 'active') {
    return { kind: 'left', how: membership }
  }
  if (departed) {
    return { kind: 'left', how: LEFT_BY_JOB[lot.state] ?? 'released' }
  }
  return lot.retained?.held ? { kind: 'held' } : null
}

/**
 * A group lot's pill, the same in every view, from the standing the server names on the lot's
 * current continuation: a lot that left reads how it left, a lot Match holds reads Waiting on
 * Match, any other its own job.
 */
function groupLotStatus(lot: LotFacts): SessionLotStatus {
  // TODO(#820): the list keeps a `replaced` lot as Left this session; Processing's read can't list it.
  const current =
    lot.continuation &&
    lot.continuation.action !== 'replaced' &&
    lot.continuation.action !== 'history'
  const standing = current ? lot.continuation?.lot : undefined
  const outcome =
    standing?.standing === 'held'
      ? { kind: 'held' as const }
      : standing?.departure
        ? { kind: 'left' as const, how: standing.departure }
        : retainedOutcome(lot, standing?.standing === 'departed')
  // TODO(#736): an archived reading lot reads its job here, superseded on Processing, stored elsewhere.
  return (
    outcome ?? {
      kind: 'job',
      state: lot.state,
      sessionState: lot.sessionState,
      ...(lot.continuation ? { continuation: lot.continuation } : {}),
    }
  )
}

/** Where a lot of the Processing read stands in its group's session, from its continuation. */
function snapshotLotStatus(
  member: Job,
  sessionState: SessionStateDto | undefined,
): SessionLotStatus {
  return groupLotStatus({ continuation: member.continuation, state: member.state, sessionState })
}

/** Where a listed lot stands in its session (`sessionState`), from its continuation. */
export function lotStatus(
  lot: SessionGroupLotDto,
  sessionState: SessionStateDto | null = null,
): SessionLotStatus {
  return groupLotStatus({
    continuation: lot.continuation,
    state: lot.state,
    sessionState,
    retained: { membership: lot.membership, held: lot.held },
  })
}

/** The batch's session list as Processing's session rows, each with its earlier attempts. */
export function listedSessions(
  rows: readonly AgentSessionDto[],
  subjects: ReadonlyMap<string, string>,
  activeLotIds: ReadonlySet<string>,
): SourceSession[] {
  // An earlier profile's attempt has no session; the snapshot doesn't list it as one either.
  return rows.flatMap((row) => {
    if (row.session_state === null) {
      return []
    }
    const step = processingStepFor(row.stage)
    const lots = listedLots(row, subjects)
    const own =
      row.subject_id === null ? 'Whole batch' : (subjects.get(row.subject_id) ?? 'Unknown subject')
    return {
      jobId: row.job_id,
      attemptId: row.attempt_id,
      step: step === 'overview' ? 'examine' : step,
      subject: sessionSubject(lots, own),
      ...(shownLots(lots) ? { lots } : {}),
      lotId: row.subject_id !== null && activeLotIds.has(row.subject_id) ? row.subject_id : null,
      state: row.session_state,
      ...(row.continuation ? { continuation: row.continuation } : {}),
      status: row.latest_status?.text ?? null,
      ...(row.failure ? { failure: row.failure } : {}),
      earlier: { count: row.earlier_attempt_count, attempts: earlierFromList(row) },
    }
  })
}
