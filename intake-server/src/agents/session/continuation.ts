import type { PoolClient } from 'pg'
import type {
  ProcessingStateDto,
  SessionContinuationDto,
  SessionContinuationStep,
  SessionStateDto,
  StartFreshEligibilityDto,
  StartFreshRefusal,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { captureInTransaction } from '#/capture/repository.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.ts'
import { groupMembers, type GroupMember } from './group-members.ts'

/**
 * Where the viewing job stands with the attempt: it is the job's current attempt, a newer attempt
 * holds the job, or none does (a lot back in the queue, which the history read shows through its
 * latest retained session).
 */
export type JobStanding = 'current' | 'moved_on' | 'unclaimed'

/** Everything the gates that continue a session read, for one job's view of one attempt. */
export interface ContinuationFacts {
  sessionState: SessionStateDto | null
  /** Committed before the worker settles the session row, as a cancel is (`commands.ts`). */
  attemptState: ProcessingStateDto
  job: JobStanding
  paused: boolean
  archived: boolean
  /** A lot group's lots, with the viewing job's; null for a session of one job's lineage. */
  group: { viewerJobId: string; members: readonly GroupMember[] } | null
  /**
   * Why Start fresh is refused for the viewing job now (`startFreshEligibility`), or null when it
   * would be accepted or wasn't asked; read only for a session a fresh one replaces.
   */
  freshRefusal: StartFreshRefusal | null
}

type Action = SessionContinuationDto['action']

/**
 * What each state's session does next: `RESUMABLE` and the wake sweep resume the idle states on a
 * message (`session-runner.ts`, `session-execution.ts`); the stopped states only Start fresh
 * replaces (`start-fresh-eligibility.ts`).
 */
const BY_STATE: Record<SessionStateDto, Action> = {
  waiting_input: 'message',
  finished: 'message',
  interrupted: 'message',
  queued: 'queued',
  waiting_for_capacity: 'queued',
  running: 'running',
  cancelling: 'running',
  failed: 'fresh',
  resume_unavailable: 'fresh',
  cancelled: 'fresh',
  waiting_for_login: 'fresh',
}

const STOPPED: Partial<Record<SessionStateDto, NonNullable<SessionContinuationDto['stopped']>>> = {
  failed: 'failed',
  resume_unavailable: 'resume_unavailable',
  cancelled: 'cancelled',
  waiting_for_login: 'waiting_for_login',
}

/** A turn still in flight settles its own cancel; the session row follows it. */
const IN_FLIGHT: ReadonlySet<SessionStateDto> = new Set(['running', 'cancelling'])

/**
 * The session's state as its gates see it: a committed cancel is final before the worker's sweep
 * (`settleCancelledIdleSessions`) writes the session row, and nothing claims or wakes a cancelled
 * attempt meanwhile (`wakePendingSessions`, `setSessionState`).
 */
function committedState(facts: ContinuationFacts & { sessionState: SessionStateDto }) {
  if (facts.attemptState === 'cancelled' && !IN_FLIGHT.has(facts.sessionState)) {
    return 'cancelled'
  }
  return facts.sessionState
}

/**
 * The batch gates in front of an action, in the order the operator clears them: the wake sweep and
 * the claim skip paused and archived batches, the inbox and Start fresh refuse archived ones
 * (`inbox.ts`, `start-fresh-eligibility.ts`), and a signed-out agent can't run a fresh session.
 */
function prerequisites(action: Action, state: SessionStateDto, facts: ContinuationFacts) {
  const needs: SessionContinuationStep[] = []
  const waitsForAgents = action === 'message' || action === 'queued'
  if (waitsForAgents && facts.paused) {
    needs.push('resume_agents')
  }
  if ((waitsForAgents || action === 'fresh') && facts.archived) {
    needs.push('unarchive')
  }
  if (state === 'waiting_for_login') {
    needs.push('sign_in')
  }
  return needs
}

/** Whether a lot's own messages reach the group's session now (`inbox.ts` `readsLot`). */
function reaches(member: GroupMember) {
  return member.membership === 'active' && !member.held && member.current
}

/**
 * A group's message from a lot that can't send one: through a lot still working in the session,
 * or, when none can take one, nothing until Match clears a lot. The group wake reads only active,
 * unheld lots' items (`lot-delivery.ts`).
 */
function throughPeer(
  continuation: SessionContinuationDto,
  group: NonNullable<ContinuationFacts['group']>,
): SessionContinuationDto {
  const viewer = group.members.find((member) => member.jobId === group.viewerJobId)
  if (!viewer || reaches(viewer)) {
    return continuation
  }
  const standing = viewer.membership === 'active' ? 'held' : 'departed'
  const peer = group.members.find(reaches)
  if (!peer) {
    return { action: 'none', needs: [], lot: { standing, via: null } }
  }
  return { ...continuation, lot: { standing, via: { job_id: peer.jobId, lot_id: peer.lotId } } }
}

/** The one decision of how a session continues, from one job's view of it. */
export function decideContinuation(facts: ContinuationFacts): SessionContinuationDto {
  if (facts.sessionState === null) {
    return { action: 'none', needs: [] }
  }
  if (facts.job === 'moved_on') {
    return { action: 'replaced', needs: [] }
  }
  // A lot back in the queue, or a group every lot has left, which the sweep ends.
  if (facts.job === 'unclaimed' || facts.attemptState === 'superseded') {
    return { action: 'history', needs: [] }
  }
  const state = committedState({ ...facts, sessionState: facts.sessionState })
  const action = BY_STATE[state]
  const stopped = STOPPED[state]
  // An archived batch is the first refusal, and a step the operator takes; the rest wait.
  const refusal = facts.freshRefusal === 'batch_archived' ? null : facts.freshRefusal
  const continuation: SessionContinuationDto = {
    action,
    needs: prerequisites(action, state, facts),
    ...(action === 'fresh' && stopped ? { stopped } : {}),
    ...(action === 'fresh' && refusal ? { fresh_refusal: refusal } : {}),
  }
  if (action === 'message' && facts.group) {
    return throughPeer(continuation, facts.group)
  }
  return continuation
}

/** One job's view of one attempt. */
export interface ContinuationView {
  attemptId: string
  jobId: string
}

export const viewKey = (view: ContinuationView) => `${view.attemptId}:${view.jobId}`

/**
 * Each view's continuation, keyed by `viewKey`, read in the caller's transaction so it agrees
 * with the rest of the read. Start fresh's eligibility is read for each job whose session only a
 * fresh one continues, unless the caller has already read it (`eligibility`).
 */
export async function readContinuations(
  client: PoolClient,
  config: ProcessingConfig,
  views: readonly ContinuationView[],
  eligibility: ReadonlyMap<string, StartFreshEligibilityDto> = new Map(),
) {
  const continuations = new Map<string, SessionContinuationDto>()
  if (!views.length) {
    return continuations
  }
  const facts = await readFacts(client, views)
  const read = await unarchivedEligibility(client, config, facts, eligibility)
  for (const fact of facts) {
    const known = read.get(fact.view.jobId) ?? eligibility.get(fact.view.jobId)
    const freshRefusal = known && !known.allowed ? known.reason : null
    continuations.set(viewKey(fact.view), decideContinuation({ ...fact, freshRefusal }))
  }
  return continuations
}

/**
 * Start fresh's eligibility for each job a fresh session continues, read as if its batch were
 * unarchived: unarchiving is a step the continuation names, and the refusal after it is the one
 * the operator meets next. A caller's reading is kept unless the archive hid what follows.
 */
async function unarchivedEligibility(
  client: PoolClient,
  config: ProcessingConfig,
  facts: readonly ViewFacts[],
  eligibility: ReadonlyMap<string, StartFreshEligibilityDto>,
) {
  const unread = facts.filter((fact) => {
    if (decideContinuation(fact).action !== 'fresh') {
      return false
    }
    const known = eligibility.get(fact.view.jobId)
    return !known || (!known.allowed && known.reason === 'batch_archived')
  })
  if (!unread.length) {
    return new Map<string, StartFreshEligibilityDto>()
  }
  const captures = new Map<string, CaptureSnapshotDto>()
  for (const batchId of new Set(unread.map((fact) => fact.batchId))) {
    const { snapshot } = await captureInTransaction(client, config, batchId)
    captures.set(batchId, { ...snapshot, archived: false })
  }
  const jobIds = [...new Set(unread.map((fact) => fact.view.jobId))]
  return startFreshEligibility(client, config, jobIds, { captures })
}

type ViewFacts = ContinuationFacts & { view: ContinuationView; batchId: string }

/** The facts each view's decision reads, before Start fresh's eligibility. */
async function readFacts(client: PoolClient, views: readonly ContinuationView[]) {
  const rows = await client.query<{
    attempt_id: string
    job_id: string
    batch_id: string
    session_state: SessionStateDto | null
    attempt_state: ProcessingStateDto
    current_attempt_id: string | null
    paused: boolean
    archived: boolean
  }>(
    `SELECT v.attempt_id, v.job_id, a.batch_id, s.session_state, a.state AS attempt_state,
            j.current_attempt_id, b.archived,
            EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id = a.batch_id) AS paused
       FROM unnest($1::uuid[], $2::uuid[]) AS v(attempt_id, job_id)
       JOIN public.processing_attempt a ON a.id = v.attempt_id
       JOIN public.processing_job j ON j.id = v.job_id
       JOIN public.capture_batch b ON b.id = a.batch_id
       LEFT JOIN public.agent_session s ON s.attempt_id = a.id`,
    [views.map((view) => view.attemptId), views.map((view) => view.jobId)],
  )
  const members = await groupMembers(client, [...new Set(views.map((view) => view.attemptId))])
  return rows.rows.map((row) => {
    const group = members.get(row.attempt_id)
    return {
      view: { attemptId: row.attempt_id, jobId: row.job_id },
      batchId: row.batch_id,
      sessionState: row.session_state,
      attemptState: row.attempt_state,
      job: jobStanding(row.current_attempt_id, row.attempt_id),
      paused: row.paused,
      archived: row.archived,
      group: group ? { viewerJobId: row.job_id, members: group } : null,
      freshRefusal: null,
    } satisfies ViewFacts
  })
}

function jobStanding(currentAttemptId: string | null, attemptId: string): JobStanding {
  if (currentAttemptId === attemptId) {
    return 'current'
  }
  return currentAttemptId === null ? 'unclaimed' : 'moved_on'
}
