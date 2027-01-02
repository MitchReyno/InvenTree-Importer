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
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'
import { inboxRefusal } from '#/agents/tools/inbox.service.ts'
import { lotGroupsOf, type LotGroup } from '#/processing/lot-groups.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { claimGate } from './claim-gate.service.ts'
import { readStageHolds, type StageHolds } from '#/processing/field-questions.service.ts'
import { groupMembers, type GroupMember } from './group/group-members.service.ts'
import { memberBlock, memberClaim, memberWork } from './group/group-turn.service.ts'
import {
  deliveryLineages,
  noticesSettling,
  resumeOwed,
  resumeWithdrawn,
  type PreparedGroupDelivery,
} from './lot-delivery.service.ts'
import { attemptInput } from '#/processing/reads.service.ts'
import {
  selectContinuationFacts,
  selectQueuedScanTakes,
  selectResumeFacts,
} from './session-reads.repository.ts'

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
  /** It is idle, or its claim would idle it, with only value notices that are still settling. */
  settling: boolean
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

/**
 * Where the viewing lot stands with a group's session: whether the inbox takes its own sends, and
 * if not, why, and a lot whose send it takes instead, one whose items wake a turn first.
 */
function groupRoute(
  group: NonNullable<ContinuationFacts['group']>,
  gates: ContinuationGates,
): { own: LotGate | null; standing?: 'held' | 'departed'; peer?: LotGate | null } {
  const own = gates.lots.find((lot) => lot.jobId === group.viewerJobId)
  if (!own || own.reads) {
    return { own: own ?? null }
  }
  const viewer = group.members.find((member) => member.jobId === group.viewerJobId)
  const standing: 'held' | 'departed' = viewer?.membership === 'active' ? 'held' : 'departed'
  const peers = gates.lots.filter((lot) => lot.jobId !== group.viewerJobId && lot.reads)
  const peer = peers.find((lot) => lot.waits.length === 0) ?? peers[0] ?? null
  return { own, standing, peer }
}

const via = (peer: LotGate | null) => (peer ? { job_id: peer.jobId, lot_id: peer.lotId! } : null)

/**
 * A group's message from the viewing lot, or, when the inbox refuses the lot's own, through a
 * peer. When none takes one, nothing until Match clears a lot.
 */
function throughPeer(
  continuation: SessionContinuationDto,
  group: NonNullable<ContinuationFacts['group']>,
  gates: ContinuationGates,
): SessionContinuationDto {
  const route = groupRoute(group, gates)
  if (!route.standing) {
    return withWaits(continuation, route.own?.waits ?? [])
  }
  if (!route.peer) {
    return withWaits(
      { action: 'none', needs: continuation.needs, lot: { standing: route.standing, via: null } },
      group.members.some((member) => member.held) ? ['match'] : [],
    )
  }
  return withWaits(
    { ...continuation, lot: { standing: route.standing, via: via(route.peer) } },
    route.peer.waits,
  )
}

/**
 * A queued group's turn, parked by the claim's gates; a lot whose sends the inbox refuses says so,
 * since the turn doesn't read its items either.
 */
function queuedGroup(
  continuation: SessionContinuationDto,
  group: NonNullable<ContinuationFacts['group']>,
  gates: ContinuationGates,
): SessionContinuationDto {
  const route = groupRoute(group, gates)
  return route.standing
    ? { ...continuation, lot: { standing: route.standing, via: via(route.peer ?? null) } }
    : continuation
}

/**
 * A running group as a lot that left it sees it: the session goes on without the lot and reads none
 * of its messages. What parks a running group's lots isn't read, so a held lot isn't marked.
 */
function besideRunningGroup(
  continuation: SessionContinuationDto,
  { viewerJobId, members }: NonNullable<ContinuationFacts['group']>,
): SessionContinuationDto {
  const viewer = members.find((member) => member.jobId === viewerJobId)
  if (!viewer || viewer.membership === 'active') {
    return continuation
  }
  const peer = members.find((member) => member.membership === 'active' && !member.held)

  return {
    ...continuation,
    lot: { standing: 'departed', via: peer ? { job_id: peer.jobId, lot_id: peer.lotId } : null },
  }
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
  return BY_STATE[committedState({ ...facts, sessionState: facts.sessionState })]
}

/** The continuation action that reads the runner's gates, or null when gates are unread. */
export function gateAction(facts: ContinuationFacts): 'message' | 'queued' | null {
  const action = stateAction(facts)
  return action === 'message' || action === 'queued' ? action : null
}

/** Whether a view's decision reads the runner's gates: a message or the queue continues it. */
export const readsGates = (facts: ContinuationFacts) => gateAction(facts) !== null

/** Whether `decideContinuation` reads `gates.wakes` for this gated action. */
export function readsWakeGate(action: 'message' | 'queued') {
  return action === 'message'
}

/** Whether `decideContinuation` reads `gates.idles` for this gated action and claim waits. */
export function readsIdleGate(
  action: 'message' | 'queued',
  claim: readonly SessionContinuationWait[],
) {
  return action === 'queued' && claim.length === 0
}

/** The one decision of how a session continues, from one job's view of it. */
// TODO(#1941): a session of another version or profile, which never starts, still reads as queued.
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
  if (action === 'running' && facts.group) {
    return besideRunningGroup(continuation, facts.group)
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
    return facts.group ? queuedGroup(queued, facts.group, gates) : queued
  }
  if (gates.settling) {
    const queued = withWaits({ ...continuation, action: 'queued' }, [
      ...gates.claim,
      'notices_settling',
    ])
    return facts.group ? queuedGroup(queued, facts.group, gates) : queued
  }
  const idle = idles ? { ...continuation, action: 'message' as const } : continuation
  if (facts.group) {
    return throughPeer(idle, facts.group, gates)
  }
  return withWaits(idle, gates.lots[0]?.waits ?? [])
}

/** One job's view of one attempt. */
export interface ContinuationView {
  attemptId: string
  jobId: string
}

export const viewKey = (view: ContinuationView) => `${view.attemptId}:${view.jobId}`

/** A session's continuation from those `readContinuations` read, which hold one for every view. */
export function continuationOf(
  continuations: ReadonlyMap<string, SessionContinuationDto>,
  view: ContinuationView,
) {
  const continuation = continuations.get(viewKey(view))
  if (!continuation) {
    throw new Error('session_continuation_missing')
  }
  return continuation
}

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
  holds: StageHolds = readStageHolds(client),
) {
  const continuations = new Map<string, SessionContinuationDto>()
  if (!views.length) {
    return continuations
  }
  const facts = await readFacts(client, views)
  const gated = facts.filter(readsGates)
  const attemptIds = [...new Set(gated.map((fact) => fact.view.attemptId))]
  const scanned = await queuedScanTakes(client, attemptIds)
  const groups = attemptIds.length
    ? await lotGroupsOf(client, attemptIds)
    : new Map<string, LotGroup>()
  for (const fact of gated) {
    const { attemptId } = fact.view
    fact.gates = await readGates(client, fact, {
      scanned: scanned.has(attemptId),
      group: groups.get(attemptId),
      holds,
    })
  }
  const read = await unarchivedEligibility(client, config, facts, eligibility, holds)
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
  holds: StageHolds,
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
  return startFreshEligibility(client, config, jobIds, { captures, holds })
}

type ViewFacts = ContinuationFacts & {
  view: ContinuationView
  batchId: string
  turnCount: bigint
}

/** The facts each view's decision reads, before Start fresh's eligibility. */
async function readFacts(client: PoolClient, views: readonly ContinuationView[]) {
  const rows = await selectContinuationFacts(
    client,
    views.map((view) => view.attemptId),
    views.map((view) => view.jobId),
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
 * queued scan and the claim would do with a queued turn. Reads only; the claim's identity repair is
 * left to the claim.
 */
async function readGates(
  client: PoolClient,
  fact: ViewFacts,
  { scanned, group, holds }: { scanned: boolean; group: LotGroup | undefined; holds: StageHolds },
): Promise<ContinuationGates> {
  const action = gateAction(fact)!
  const { attemptId } = fact.view

  const reads = async (jobId: string) =>
    (await inboxRefusal(client, jobId, attemptId, false)) === null

  if (!group) {
    const gate = await claimGate(
      client,
      {
        manifest: await sealedInput(client, attemptId),
        grouped: false,
        attemptId,
        jobId: fact.view.jobId,
      },
      { holds },
    )
    if (gate.kind === 'cancel') {
      return { lots: [], claim: 'settles', wakes: false, idles: false, settling: false }
    }
    const waits: SessionContinuationWait[] = [
      ...(scanned ? [] : ['match' as const]),
      ...(gate.kind === 'wait' ? [gate.block] : []),
    ]
    return {
      lots: [{ jobId: fact.view.jobId, lotId: null, reads: await reads(fact.view.jobId), waits }],
      claim: [...new Set(waits)],
      ...(await readIdleGates(client, fact, action, waits, fact.view.jobId, undefined)),
    }
  }
  const work = await memberWork(client, attemptId)
  // The lots whose items wake the group (`groupPendingInbox`), and why each other one doesn't.
  const deliveredLineages = await deliveryLineages(client, group, work, holds)
  const delivered = new Set(deliveredLineages)
  const lots: LotGate[] = []
  for (const member of fact.group?.members ?? []) {
    const lot = work.find((item) => item.jobId === member.jobId)
    const block =
      lot && !delivered.has(member.jobId)
        ? await memberBlock(client, attemptId, lot, { holds })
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
    claims.push(await memberClaim(client, attemptId, lot, { holds }))
  }
  const remaining = claims.filter((claim) => claim.outcome !== 'retired')
  if (!remaining.length) {
    return { lots, claim: 'settles', wakes: false, idles: false, settling: false }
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
    ...(await readIdleGates(client, fact, action, waits, group.lineageId, group, {
      work,
      lineages: deliveredLineages,
    })),
  }
}

/** Whether an idle session is woken with no new message, or a queued one goes back to idle. */
async function readIdleGates(
  client: PoolClient,
  fact: ViewFacts,
  action: 'message' | 'queued',
  waits: readonly SessionContinuationWait[],
  lineageId: string,
  group: LotGroup | undefined,
  prepared?: PreparedGroupDelivery,
) {
  const { attemptId } = fact.view
  const wakes =
    readsWakeGate(action) && (await resumeOwed(client, attemptId, lineageId, group, prepared))
  const idles =
    readsIdleGate(action, waits) &&
    (await resumeWithdrawn(client, await resumeFacts(client, fact), group, prepared))
  const parked = action === 'message' ? !wakes : idles
  const settling = parked && (await noticesSettling(client, attemptId, lineageId, group, prepared))
  return { wakes, idles, settling }
}

/** What `resumeWithdrawn` reads of the session row, as the claim reads it. */
async function resumeFacts(client: PoolClient, fact: ViewFacts) {
  const [row] = await selectResumeFacts(client, fact.view.attemptId)
  return { ...row, attemptId: fact.view.attemptId, turnCount: fact.turnCount }
}

/** The attempts the start pass's scan (`selectStartableSessions`) takes past Match (`attemptNotHeld`). */
async function queuedScanTakes(client: PoolClient, attemptIds: readonly string[]) {
  if (!attemptIds.length) {
    return new Set<string>()
  }
  const rows = await selectQueuedScanTakes(client, attemptIds)
  return new Set(rows.filter((row) => row.takes).map((row) => row.attemptId))
}

async function sealedInput(client: PoolClient, attemptId: string) {
  const [row] = await attemptInput(client, attemptId)
  return decodeSessionInput(row.bytes, row.digest)
}
