import type { PoolClient } from 'pg'
import type {
  ProcessingStateDto,
  SessionContinuationDto,
  SessionContinuationStep,
  SessionContinuationWait,
  SessionStateDto,
  StartFreshEligibilityDto,
  StartFreshRefusal,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { captureInTransaction } from '#/capture/repository.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.ts'
import { and, eq, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { inboxRefusal } from '#/agents/tools/inbox.ts'
import { agentSessions } from '#/agents/schema.ts'
import { lotGroupOf } from '#/processing/lot-groups.ts'
import { attemptNotHeld } from '#/processing/match/held.ts'
import { processingAttempts, processingInputs, processingJobs } from '#/processing/schema.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { claimGate } from './claim-gate.ts'
import { crashLimitSql } from './crash-limit.ts'
import { groupMembers, type GroupMember } from './group-members.ts'
import { lookAtPin, memberBlock, memberClaim, memberWork } from './group-turn.ts'
import { deliveryLineages, resumeOwed, resumeWithdrawn } from './lot-delivery.ts'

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
  /** The session is crash-limited (`crashLimitSql`): the sweep never wakes it again. */
  crashLimited: boolean
  /** A lot group's lots, with the viewing job's; null for a session of one job's lineage. */
  group: { viewerJobId: string; members: readonly GroupMember[] } | null
  /**
   * Why Start fresh is refused for the viewing job now (`startFreshEligibility`), or null when it
   * would be accepted or wasn't asked; read only for a session a fresh one replaces.
   */
  freshRefusal: StartFreshRefusal | null
  /**
   * What the runner's own gates say past the batch's pause and archive, read for a session a
   * message or the queue continues; null for any other.
   */
  gates: ContinuationGates | null
}

/** One lot a message can name: whether the inbox takes it, and what parks its items. */
export interface LotGate {
  jobId: string
  lotId: string | null
  /** The inbox takes a send from this lot naming the session (`inboxRefusal`, unarchived). */
  reads: boolean
  /**
   * What stops its items waking a turn: for a group, why `deliveryLineages` leaves it out
   * (`memberBlock`); for one lot's session, the queued scan and the claim (`claimGate`).
   */
  waits: SessionContinuationWait[]
}

export interface ContinuationGates {
  /** The viewing job's lot first, then the group's other lots. */
  lots: LotGate[]
  /**
   * What stops a queued turn starting: the queued scan's Match filter (`attemptNotHeld`) and the
   * claim (`claimGate`, or `memberClaim` for each group lot); `settles` when the claim would
   * settle the session without a turn.
   */
  claim: SessionContinuationWait[] | 'settles'
  /**
   * The wake sweep queues the idle session with no new message (`resumeOwed`).
   */
  wakes: boolean
  /**
   * A queued resume has nothing left to do, so its claim puts the session back as its last turn
   * left it, without a turn (`resumeWithdrawn`).
   */
  idles: boolean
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

type Stopped = NonNullable<SessionContinuationDto['stopped']>

const STOPPED: Partial<Record<SessionStateDto, Stopped>> = {
  failed: 'failed',
  resume_unavailable: 'resume_unavailable',
  cancelled: 'cancelled',
  waiting_for_login: 'waiting_for_login',
}

/**
 * The continuation a crash-limited `interrupted` session has, whatever else holds: only Start
 * fresh continues it. Reads that count sessions without working out their whole continuation
 * (`processingSummary`, the header) take this, so they agree with it.
 */
export function crashedStop(state: SessionStateDto | null, crashLimited: boolean) {
  return state === 'interrupted' && crashLimited
    ? ({ action: 'fresh', stopped: 'crashed' } as const)
    : undefined
}

/**
 * The action the committed state gives, and what stopped the session when only a fresh one
 * continues it: a crash-limited `interrupted` session no message or wake continues.
 */
function stateStep(
  state: SessionStateDto,
  facts: ContinuationFacts,
): { action: Action; stopped?: Stopped } {
  const crashed = crashedStop(state, facts.crashLimited)
  if (crashed) {
    return crashed
  }
  return { action: BY_STATE[state], stopped: STOPPED[state] }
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

/** The viewing lot's standing in its group's session, with how it left when it has. */
type LotStanding = Omit<NonNullable<SessionContinuationDto['lot']>, 'via'>

/**
 * Where the viewing lot stands in its group's session, whatever the session's outcome: Match holds
 * it, it has left (and how, from its retained membership), or (null) the session reads it. A lot
 * the session doesn't read keeps this on every outcome, so each view of the lot reads the same
 * standing (`readsLot` refuses the same lots) and names its departure the same way.
 */
function viewerStanding(group: ContinuationFacts['group']): LotStanding | null {
  const viewer = group?.members.find((member) => member.jobId === group.viewerJobId)
  if (!viewer) {
    return null
  }
  if (viewer.membership !== 'active') {
    return { standing: 'departed', departure: viewer.membership }
  }
  return viewer.held ? { standing: 'held' } : null
}

/**
 * A group lot still in the session whose message the session takes instead of the viewing lot's,
 * one whose items wake a turn first; null when none takes one.
 */
function peerRoute(group: NonNullable<ContinuationFacts['group']>, gates: ContinuationGates) {
  const peers = gates.lots.filter((lot) => lot.jobId !== group.viewerJobId && lot.reads)
  return peers.find((lot) => lot.waits.length === 0) ?? peers[0] ?? null
}

const via = (peer: LotGate | null) => (peer ? { job_id: peer.jobId, lot_id: peer.lotId! } : null)

/**
 * A group's message from the viewing lot, or, when the session doesn't read the lot, through a
 * peer. When none takes one, nothing until Match clears a lot.
 */
function throughPeer(
  continuation: SessionContinuationDto,
  group: NonNullable<ContinuationFacts['group']>,
  gates: ContinuationGates,
  standing: LotStanding | null,
): SessionContinuationDto {
  if (!standing) {
    const own = gates.lots.find((lot) => lot.jobId === group.viewerJobId)
    return withWaits(continuation, own?.waits ?? [])
  }
  const peer = peerRoute(group, gates)
  if (!peer) {
    return withWaits(
      { action: 'none', needs: continuation.needs, lot: { ...standing, via: null } },
      group.members.some((member) => member.held) ? ['match'] : [],
    )
  }
  return withWaits({ ...continuation, lot: { ...standing, via: via(peer) } }, peer.waits)
}

/**
 * A queued group's turn, parked by the claim's gates; a lot the session doesn't read says so,
 * since the turn doesn't read its items either.
 */
function queuedGroup(
  continuation: SessionContinuationDto,
  group: NonNullable<ContinuationFacts['group']>,
  gates: ContinuationGates,
  standing: LotStanding | null,
): SessionContinuationDto {
  // TODO(#542): drops the viewing lot's own delivery block, so a lot a Capture edit took out of
  // delivery reads as read by the queued turn.
  return standing
    ? { ...continuation, lot: { ...standing, via: via(peerRoute(group, gates)) } }
    : continuation
}

function withWaits(
  continuation: SessionContinuationDto,
  waits: readonly SessionContinuationWait[],
): SessionContinuationDto {
  return waits.length ? { ...continuation, waits_for: [...new Set(waits)] } : continuation
}

const SETTLED: SessionContinuationDto = { action: 'history', needs: [] }

/** The action a session's state and standing give, before the runner's gates are read. */
function stateAction(facts: ContinuationFacts): Action {
  if (facts.sessionState === null) {
    return 'none'
  }
  if (facts.job === 'moved_on') {
    return 'replaced'
  }
  if (facts.job === 'unclaimed' || facts.attemptState === 'superseded') {
    return 'history'
  }
  return stateStep(committedState({ ...facts, sessionState: facts.sessionState }), facts).action
}

/** Whether a view's decision reads the runner's gates: a message or the queue continues it. */
export const readsGates = (facts: ContinuationFacts) => {
  const action = stateAction(facts)
  return action === 'message' || action === 'queued'
}

/** Lots other than the viewing one still active in the session and still holding it. */
function othersActive(group: ContinuationFacts['group']) {
  return (
    group?.members.some(
      (member) =>
        member.jobId !== group.viewerJobId && member.membership === 'active' && member.current,
    ) ?? false
  )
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
  const { action, stopped } = stateStep(state, facts)
  // Decided once, apart from the outcome: every outcome that keeps the lot in its group carries it.
  const standing = viewerStanding(facts.group)
  // An archived batch is the first refusal, and a step the operator takes; the rest wait.
  const refusal = facts.freshRefusal === 'batch_archived' ? null : facts.freshRefusal
  const continuation: SessionContinuationDto = {
    action,
    needs: prerequisites(action, state, facts),
    ...(action === 'fresh' && stopped ? { stopped } : {}),
    ...(stopped === 'crashed' && othersActive(facts.group) ? { lot_group: true as const } : {}),
    ...(action === 'fresh' && refusal ? { fresh_refusal: refusal } : {}),
    // A message's peer route is filled in below; no lot routes a running or stopped session's.
    ...(standing ? { lot: { ...standing, via: null } } : {}),
  }
  if (action !== 'message' && action !== 'queued') {
    return continuation
  }
  const gates = facts.gates
  if (!gates) {
    throw new Error('continuation_gates_unread')
  }
  // A claim that settles the session (a retired lot, a first turn whose identity broke) ends it.
  if (gates.claim === 'settles') {
    return SETTLED
  }
  // A queued resume the claim puts back reads as the idle session it becomes; an idle session the
  // sweep wakes by itself is as good as queued.
  const idles = action === 'queued' && gates.claim.length === 0 && gates.idles
  if (!idles && (action === 'queued' || gates.wakes)) {
    const queued = withWaits({ ...continuation, action: 'queued' }, gates.claim)
    return facts.group ? queuedGroup(queued, facts.group, gates, standing) : queued
  }
  const idle = idles ? { ...continuation, action: 'message' as const } : continuation
  if (facts.group) {
    return throughPeer(idle, facts.group, gates, standing)
  }
  return withWaits(idle, gates.lots[0]?.waits ?? [])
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
  for (const fact of facts) {
    if (readsGates(fact)) {
      fact.gates = await readGates(client, fact)
    }
  }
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
    if (stateAction(fact) !== 'fresh') {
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

type ViewFacts = ContinuationFacts & {
  view: ContinuationView
  batchId: string
  turnCount: bigint
}

/** The facts each view's decision reads, before Start fresh's eligibility. */
async function readFacts(client: PoolClient, views: readonly ContinuationView[]) {
  const rows = await client.query<{
    attempt_id: string
    job_id: string
    batch_id: string
    session_state: SessionStateDto | null
    turn_count: string | null
    attempt_state: ProcessingStateDto
    current_attempt_id: string | null
    paused: boolean
    archived: boolean
    crash_limited: boolean
  }>(
    `SELECT v.attempt_id, v.job_id, a.batch_id, s.session_state, s.turn_count::text, a.state AS attempt_state,
            j.current_attempt_id, b.archived, COALESCE(${crashLimitSql('s')}, false) AS crash_limited,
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
      turnCount: BigInt(row.turn_count ?? 0),
      attemptState: row.attempt_state,
      job: jobStanding(row.current_attempt_id, row.attempt_id),
      paused: row.paused,
      archived: row.archived,
      crashLimited: row.crash_limited,
      group: group ? { viewerJobId: row.job_id, members: group } : null,
      freshRefusal: null,
      gates: null,
    } satisfies ViewFacts as ViewFacts
  })
}

function jobStanding(currentAttemptId: string | null, attemptId: string): JobStanding {
  if (currentAttemptId === attemptId) {
    return 'current'
  }
  return currentAttemptId === null ? 'unclaimed' : 'moved_on'
}

/**
 * The runner's own gates for one view, past the batch's pause and archive (the steps in `needs`):
 * whether the inbox takes each lot's send, what keeps its items from waking a turn, and what the
 * queued scan and the claim would do with a queued turn. Reads only; the claim's pin repair is
 * left to the claim.
 */
// TODO(#543): doesn't read the claim's retired-profile check, so a retained `shared-vm-agent/2`
// session reads as continuing by message though its claim fails it.
async function readGates(client: PoolClient, fact: ViewFacts): Promise<ContinuationGates> {
  const { attemptId } = fact.view

  const reads = async (jobId: string) =>
    (await inboxRefusal(client, jobId, attemptId, false)) === null

  const scanned = await queuedScanTakes(client, attemptId)
  const group = await lotGroupOf(client, attemptId)
  if (!group) {
    const gate = await claimGate(
      client,
      {
        manifest: await sealedInput(client, attemptId),
        grouped: false,
        turnCount: fact.turnCount,
        attemptId,
        jobId: fact.view.jobId,
        batchId: fact.batchId,
      },
      lookAtPin,
    )
    if (gate.kind === 'cancel') {
      return { lots: [], claim: 'settles', wakes: false, idles: false }
    }
    const waits: SessionContinuationWait[] = [
      ...(scanned ? [] : ['match' as const]),
      ...(gate.kind === 'wait' ? [gate.block] : []),
    ]
    return {
      lots: [{ jobId: fact.view.jobId, lotId: null, reads: await reads(fact.view.jobId), waits }],
      claim: [...new Set(waits)],
      wakes: await resumeOwed(client, attemptId, fact.view.jobId, undefined),
      idles: await resumeWithdrawn(client, await resumeFacts(client, fact), undefined),
    }
  }
  const work = await memberWork(client, attemptId)
  // The lots whose items wake the group (`groupPendingInbox`), and why each other one doesn't.
  const delivered = new Set(await deliveryLineages(client, group, true))
  const lots: LotGate[] = []
  for (const member of fact.group?.members ?? []) {
    const lot = work.find((item) => item.jobId === member.jobId)
    const block =
      lot && !delivered.has(member.jobId)
        ? await memberBlock(client, attemptId, lot, { started: true })
        : null
    lots.push({
      jobId: member.jobId,
      lotId: member.lotId,
      reads: await reads(member.jobId),
      // A lot that has left isn't delivered; the inbox refuses its sends as well.
      waits: block ? [block] : [],
    })
  }
  const viewer = fact.view.jobId
  lots.sort((left, right) => Number(right.jobId === viewer) - Number(left.jobId === viewer))
  // The claim runs while any lot is runnable, and settles a group none remains in (`claimGroupLots`).
  const claims = []
  for (const lot of work) {
    claims.push(await memberClaim(client, attemptId, lot, fact.turnCount, lookAtPin))
  }
  const remaining = claims.filter(
    (claim) => claim.outcome !== 'retired' && claim.outcome !== 'released',
  )
  if (!remaining.length) {
    return { lots, claim: 'settles', wakes: false, idles: false }
  }
  const runs = scanned && claims.some((claim) => claim.outcome === 'runnable')
  const waits = runs
    ? []
    : [
        ...(scanned ? [] : ['match' as const]),
        ...claims.flatMap((claim) => (claim.block ? [claim.block] : [])),
      ]
  return {
    lots,
    claim: [...new Set(waits)],
    wakes: await resumeOwed(client, attemptId, group.lineageId, group),
    idles: await resumeWithdrawn(client, await resumeFacts(client, fact), group),
  }
}

/** What `resumeWithdrawn` reads of the session row, as the claim reads it. */
async function resumeFacts(client: PoolClient, fact: ViewFacts) {
  const [row] = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        startupTimeouts: agentSessions.startupTimeouts,
        providerSessionId: agentSessions.nativeSessionId,
        jobId: processingAttempts.jobId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .where(eq(agentSessions.attemptId, fact.view.attemptId)),
  )
  return { ...row, attemptId: fact.view.attemptId, turnCount: fact.turnCount }
}

/** Whether the wake sweep's queued scan takes the attempt past Match (`attemptNotHeld`). */
async function queuedScanTakes(client: PoolClient, attemptId: string) {
  const db = queryDatabase(client)
  const rows = await executeDatabaseQuery(
    db
      .select({ takes: sql<boolean>`${attemptNotHeld(db)}` })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .where(and(eq(agentSessions.attemptId, attemptId))),
  )
  return rows[0]?.takes ?? false
}

async function sealedInput(client: PoolClient, attemptId: string) {
  const db = queryDatabase(client)
  const [row] = await executeDatabaseQuery(
    db
      .select({ bytes: processingInputs.manifestBytes, digest: processingInputs.manifestDigest })
      .from(processingAttempts)
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .where(eq(processingAttempts.id, attemptId)),
  )
  return decodeSessionInput(row.bytes, row.digest)
}
