import { failureCauseCode, NativeSessionError, sessionFailure } from '#/agents/failure-model.ts'
import { retainSessionFailure } from '#/agents/failures.ts'
import type {
  AgentSelectionDto,
  RawOutputCaptureDto,
  SessionFailureDto,
} from '@invimport/contracts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import type { RawOutputWriter } from '#/agents/raw-output-storage.ts'
import { claimPinnedIdentity } from '#/processing/stable-identity.ts'
import { claimGate } from './claim-gate.ts'
import { matchGate } from '#/processing/match/gate.ts'
import { markModesContinued, owedModes } from '#/processing/match/modes.ts'
import { supersedeJobAttempts } from '#/processing/jobs.ts'
import {
  LIVE_ATTEMPT_STATES,
  lotGroupOf,
  lotGroupOfLineage,
  sessionLineageFor,
  type LotGroup,
} from '#/processing/lot-groups.ts'
import {
  claimGroupLots,
  retainHeldLotWaits,
  groupLive,
  groupOpenQuestions,
  lockGroupJobs,
  memberWork,
  type MemberWork,
} from './group-turn.ts'
import {
  acknowledgeGroupLane,
  deliveryLineages,
  GroupDeliveries,
  groupPendingInbox,
  resumeOwed,
  resumeWithdrawn,
  nextGroupDelivery,
  turnOwed,
} from './lot-delivery.ts'
import { recordCrashStreak } from './crash-limit.ts'
import { groupBrief, type LotOpeningInput } from './group-opening.ts'
import { join } from 'node:path'
import { and, eq, inArray, notExists, or, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { ProcessingInputV7Dto, SessionInputDto, SessionStateDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import type { EventKind } from '#/live/topics.ts'
import { captureBatches } from '#/capture/schema.ts'
import { commands } from '#/db/schema.ts'
import {
  drainFenced,
  parkSession,
  sessionParked,
  withholdTurnInbox,
  type ParkReason,
} from '#/agents/vm-drain.ts'
import {
  processingAttempts,
  processingInputs,
  processingProfileRecords,
  processingQuestions,
} from '#/processing/schema.ts'
import { lockProcessingAttempt, transitionAttempt } from '#/processing/state.ts'
import { withoutRemovedMedia } from '#/processing/brief-removal.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { webAccess } from '#/processing/session-policy.ts'
import { expectedToolProfile } from '#/processing/stage-policy.ts'
import { openingBrief, pageToken } from '#/processing/brief-pages.ts'
import { fail } from '#/processing/model.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { decodeMediaInputs } from '#/media/inputs.ts'
import { agentBatchPauses, agentSessionInbox, agentSessions, agentSlots } from '#/agents/schema.ts'
import { privateDirectory, type NativeAgentHost } from '#/agents/environment.ts'
import { recordSentEffort, recordSessionProgress } from './sessions.ts'
import {
  requireSupervisorFence,
  SupervisorLockLostError,
  type SupervisorFence,
} from '#/agents/supervisor-fence.ts'
import { issueSessionCapability, revokeSessionCapability } from '#/agents/tools/capability.ts'
import {
  acknowledgeSessionInbox,
  deliverableInboxItem,
  lockInboxBatch,
  pendingSessionInbox,
  releaseInboxItems,
  deliverablePayload,
} from '#/agents/tools/inbox.ts'
import { ASK_GUIDANCE } from '#/agents/tools/ask-guidance.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.ts'
import { syntheticTurn } from './synthetic-turn.ts'
import { nativeDriver } from './turn-runtime.ts'
import {
  claimSessionSlot,
  SlotLockBusy,
  recordSlotTurn,
  recordTurnChild,
  requireTurnOwned,
  releaseSessionSlot,
  TurnAttemptNotRunning,
  type TurnChild,
} from './slots.ts'
import {
  SessionCapacityUnavailable,
  SessionResumeUnavailable,
  type SessionTurn,
} from './session-adapters.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { workerRuns } from './worker-profiles.ts'

/** Tools every session gets; the lot-forming tools are added for the Examine lead session. */
/**
 * Admission timeouts in a row that put a session back in the queue; the next one fails it. A
 * loaded VM gets two more chances to start the CLI, and a VM that never can stops retrying.
 */
export const MAX_STARTUP_RETRIES = 2

/** How long a wake waits for any one of its locks; the pool's statement timeout is 5 s. */
export const WAKE_LOCK_TIMEOUT_MS = 1_000
const SLOT_WAIT_MS = 500
const SLOT_WAIT_LIMIT_MS = 30_000
const CANCEL_POLL_MS = 500

export const SESSION_TOOLS = ['ask', 'fetch_evidence', 'propose', 'read_inbox', 'reply', 'status']
/** The batch's Examine lead session also forms lots. */
export const LEAD_SESSION_TOOLS = [
  ...SESSION_TOOLS,
  'propose_lot',
  'read_batch',
  'record_observation',
  'regroup',
]
/** A `/7` Examine lead also reads its stage's guide, draws grids and matches logos. */
export const STAGE_LEAD_SESSION_TOOLS = [
  ...LEAD_SESSION_TOOLS,
  'inspect_region',
  'match_logo',
  'read_guide',
]
/** A `/7` Research or Images session also reads its stage's guide and its lot's brief. */
const STAGE_LOT_SESSION_TOOLS = [...SESSION_TOOLS, 'read_guide', 'read_lot']
/** A `/7` Research session also looks up the catalogue vocabulary and matches logos. */
export const STAGE_RESEARCH_SESSION_TOOLS = [
  ...STAGE_LOT_SESSION_TOOLS,
  'match_logo',
  'read_vocabulary',
]
/** A `/7` Images session also draws grids, previews crops and proposes them. */
export const STAGE_IMAGES_SESSION_TOOLS = [
  ...STAGE_LOT_SESSION_TOOLS,
  'inspect_region',
  'preview_images',
  'propose_images',
]

/** The intake tools a session is offered, from its sealed input. */
export function sessionToolNames(manifest: SessionInputDto) {
  if (manifest.schema_version !== 'bench-intake-input/7') {
    return manifest.stage === 'examine' ? LEAD_SESSION_TOOLS : SESSION_TOOLS
  }
  if (manifest.stage === 'examine') {
    return STAGE_LEAD_SESSION_TOOLS
  }
  return manifest.stage === 'research' ? STAGE_RESEARCH_SESSION_TOOLS : STAGE_IMAGES_SESSION_TOOLS
}

/** Profiles that run on a paired VM deployment, whose turns only that deployment drains. */
const LEAD_INSTRUCTIONS = [
  'You are this batch’s Examine lead session: find the items in the evidence, group them into lots and identify each lot, looping until the lots are stable.',
  'Fetch each photo with fetch_evidence. Whole photos can arrive at original size; give regions in the page sizes it returns. A photo can hold several items, and one item can appear in several photos.',
  'Record each item you see with record_observation: one region per item, with its markings and any visible count. Say in its readings what the markings were read from (source_kind) and how sure you are (agreement).',
  'Group observations of the same physical thing with propose_lot: the front and back of one packet are one lot; the same part number with different date codes are separate lots that may share one Part.',
  'Publish markings, identity and quantity for each lot with propose. A quantity is an estimate with its basis; never add up photos of the same items, and count an observation with same_item_as once with the one it names.',
  'An identity relies on the lot’s current observation set: cite it in relies_on as {kind: "observation_set", lot_id, version} with the observation_set_version read_batch returns. That makes the identity stable, which starts the lot’s Research and Images; after you regroup a lot, publish its identity again.',
  'Call read_batch for the current lots, Parts and observations. Pass the revision from your last tool response as base_revision. On a stale result, read_batch again and re-plan. Lots and observations the operator edited only accept suggestions; a response with suggested: true changed nothing else.',
  'Evidence notes and groups are hints, not lot boundaries. When new evidence arrives in the inbox, examine only that evidence.',
].join(' ')

type AttemptState = Parameters<typeof transitionAttempt>[3]
const attemptStateFor: Record<SessionStateDto, AttemptState> = {
  queued: 'queued',
  running: 'running',
  waiting_input: 'waiting_for_user',
  finished: 'ready',
  cancelling: 'running',
  cancelled: 'cancelled',
  interrupted: 'interrupted',
  failed: 'failed',
  waiting_for_login: 'waiting_for_login',
  waiting_for_capacity: 'waiting_for_capacity',
  resume_unavailable: 'interrupted',
}
/** States a new inbox item resumes. Running sessions receive it in turn instead. */
const RESUMABLE: SessionStateDto[] = ['waiting_input', 'finished', 'interrupted']

export interface SessionDriverContext {
  identity: { attemptId: string; turn: string; lineage: string }
  manifest: SessionInputDto
  cwd: string
  signal: AbortSignal
  /**
   * Commits what the turn is about to start outside its worker, before starting it, so a restart
   * can confirm it gone. The runner provides it; a guest-side context has none.
   */
  recordChild?: (child: TurnChild) => Promise<void>
  /**
   * Records that a photo view's image was handed to the provider, which a `/7` citation needs.
   * Called by a driver that hands images over itself, after it has; the runner provides it.
   */
  releaseView?: (viewSeq: string) => Promise<void>
  /**
   * Sends the turn under the lot's Match lock, after checking Match still lets it run, for a
   * driver that waits between the runner's own check and the send. Throws
   * `SessionCapacityUnavailable`, having sent nothing, when Match now holds it.
   */
  sendGate?: (send: () => Promise<void>) => Promise<void>
  /** A lot group's lots, each with its own sealed input, in membership order; absent otherwise. */
  lots?: readonly MemberWork[]
  /** Where the turn's raw output record goes; absent when nothing keeps it. */
  rawOutput?: RawOutputSink
  /**
   * On a VM profile, the credential version the turn's lane is started for; absent, the guest
   * default. Nothing sets it until the in-use rows exist.
   */
  credentialVersion?: string
}
export type SessionDriver = (turn: SessionTurn, context: SessionDriverContext) => Promise<void>

export interface SessionRunnerDeps {
  pool: Pool
  config: ProcessingConfig
  host: NativeAgentHost
  toolUrl: string
  /** Replaces the provider for a profile, for the synthetic profile and process tests. */
  drivers?: Partial<Record<SessionInputDto['profile_id'], SessionDriver>>
  /** Overrides the per-turn deadline, for tests. */
  turnDeadlineMs?: number
  /** The worker's supervisor fence; every worker passes it, tests without a supervisor omit it. */
  fence?: SupervisorFence
  /** Overrides `SETTLEMENT_FENCE_RETRY_MS`, for tests. */
  settlementFenceRetryMs?: number
  /** Told the CLI version a turn's admission reported, so a new version's models are read. */
  onCliVersion?: (selection: AgentSelectionDto, version: string) => void
  /** How many turns the agent VM holds, read at each claim; absent without a VM bridge. */
  turnCapacity?: () => number
  /**
   * For tests: given each turn's raw output record once it is finalized, or undefined when the
   * turn has none; the turn waits for it. A capture runs when this or `rawOutputWriter` is set.
   */
  onRawOutput?: (capture: RawOutputCaptureDto | undefined, turn: RawOutputTurn) => void
  /**
   * Takes settled turns' records and stores them apart from the turns, so a turn never waits on
   * its store. Absent, no record is stored.
   */
  rawOutputWriter?: RawOutputWriter
}

/** The turn a raw output record belongs to, and how it settled. */
export interface RawOutputTurn {
  attemptId: string
  turn: bigint
  next: SessionStateDto
}

/** Capture stops this long before the turn's deadline, so settlement never waits on it. */
const RAW_OUTPUT_CUTOFF_RESERVE_MS = 2_000

/** A turn longer than this is stopped and reaped; the session fails rather than resuming a stall. */
export const SESSION_TURN_DEADLINE_MS = 15 * 60 * 1000

/**
 * How long a settlement the fence refused is retried: longer than a replacement's barrier
 * (`SUPERVISOR_FENCE_WAIT_MS`), so one that then refuses to start has let the lock go within it,
 * and inside the worker's 30 s shutdown wait.
 */
export const SETTLEMENT_FENCE_RETRY_MS = 20_000
const SETTLEMENT_FENCE_RETRY_INTERVAL_MS = 500

/**
 * Retries a settlement while the fence refuses it; a refusal comes before it changed anything.
 * The bound uses a monotonic clock and no retry starts past it. The first refusal is logged,
 * with the attempt only.
 */
async function retryFenceRefusal<T>(
  write: () => Promise<T>,
  attemptId: string,
  boundMs: number,
): Promise<T> {
  const until = performance.now() + boundMs
  let reported = false
  for (;;) {
    try {
      return await write()
    } catch (error) {
      const retryable = error instanceof SupervisorLockLostError && performance.now() < until
      if (!retryable) {
        throw error
      }
    }
    if (!reported) {
      reported = true
      process.stderr.write(
        `${JSON.stringify({ event: 'settlement_fence_refused', attempt_id: attemptId })}\n`,
      )
    }
    const remaining = until - performance.now()
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, Math.min(SETTLEMENT_FENCE_RETRY_INTERVAL_MS, remaining))),
    )
    if (performance.now() >= until) {
      throw new SupervisorLockLostError()
    }
  }
}

/**
 * Locks a session's Processing rows in the order every writer of them takes: a lot group's jobs in
 * id order, then the attempt's own job, then the attempt. The session row and slot come after.
 */
async function lockSessionAttempt(client: PoolClient, attemptId: string, jobId: string) {
  // A lot group's session is named by its lineage, not a job: its attempt's own job anchors it.
  const anchor = await client.query<{ job_id: string }>(
    'SELECT job_id FROM public.processing_attempt WHERE id=$1',
    [attemptId],
  )
  // A lot group's jobs, all of which follow its attempt, are locked first, as tool calls lock them.
  await lockGroupJobs(client, attemptId)
  return lockProcessingAttempt(client, anchor.rows[0]?.job_id ?? jobId, attemptId)
}

/**
 * Same lock order as the tool handlers (job, attempt, then session row). With `expected`, the
 * change applies only from those states, so concurrent claims cannot both win.
 */
async function setSessionState(
  client: PoolClient,
  attemptId: string,
  jobId: string,
  requested: SessionStateDto,
  expected?: SessionStateDto[],
  { countTurn = false }: { countTurn?: boolean } = {},
): Promise<SessionStateDto | false> {
  const { job, attempt } = await lockSessionAttempt(client, attemptId, jobId)
  // Processing owns cancellation: a cancelled or superseded attempt is never revived.
  // A replaced attempt (no longer the job's current one) is treated the same way; a lot group's
  // attempt is replaced once none of its lots names it.
  const group = await lotGroupOf(client, attemptId)
  const replaced = group
    ? !(await groupLive(client, attemptId))
    : job.current_attempt_id !== attempt.id
  const cancelled = attempt.state === 'cancelled' || attempt.state === 'superseded' || replaced
  const state: SessionStateDto = cancelled ? 'cancelled' : requested
  const updated = await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({
        sessionState: state,
        ...(state === 'queued' ? { queuedSince: sql`now()` } : {}),
        ...(countTurn && !cancelled ? { turnCount: sql`${agentSessions.turnCount}+1` } : {}),
      })
      .where(
        and(
          eq(agentSessions.attemptId, attemptId),
          expected ? inArray(agentSessions.sessionState, expected) : undefined,
        ),
      )
      .returning({ attemptId: agentSessions.attemptId }),
  )
  if (!updated.length) {
    return false
  }
  if (group && replaced && LIVE_ATTEMPT_STATES.some((live) => live === attempt.state)) {
    await transitionAttempt(client, job, attempt, 'cancelled')
  }
  if (!cancelled) {
    await transitionAttempt(client, job, attempt, attemptStateFor[state])
    if (group && state === 'finished') {
      await retainHeldLotWaits(client, attemptId)
    }
  }
  return state
}

/** The hint a session transition publishes, last in its transaction. */
type SessionHint = Extract<EventKind, 'processing_changed' | 'session_changed'>

async function publish(client: PoolClient, batchId: string, kind: SessionHint) {
  const batches = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ streamId: captureBatches.streamId })
      .from(captureBatches)
      .where(eq(captureBatches.id, batchId)),
  )
  await appendEvent(client, batches[0].streamId, kind, { batch_id: batchId })
}

/**
 * Processing's hint unless only the session moved: a request settled as `cancelled` because the
 * attempt was already cancelled or replaced leaves the attempt and job as they were.
 */
function transitionHint(requested: SessionStateDto, settled: SessionStateDto | false): SessionHint {
  const onlySessionMoved = settled === 'cancelled' && requested !== 'cancelled'
  return onlySessionMoved ? 'session_changed' : 'processing_changed'
}

/** A worker start never continues a turn that was in flight; those sessions wait for a resume. */
export async function interruptRunningSessions(
  pool: Pool,
  config: ProcessingConfig,
  fence?: SupervisorFence,
) {
  // Only this worker's account: another actor's worker may be running its own sessions.
  const running = await executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        attemptId: agentSessions.attemptId,
        turnCount: agentSessions.turnCount,
        jobId: processingAttempts.jobId,
        batchId: processingAttempts.batchId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(commands.actorId, config.actorId),
          eq(commands.targetId, config.targetId),
          eq(commands.targetContextId, config.targetContextId),
          inArray(agentSessions.sessionState, ['running', 'cancelling']),
          // A session still holding a slot is not this sweep's: its turn may still be running.
          notExists(
            queryDatabase(pool)
              .select({ slot: agentSlots.slotIndex })
              .from(agentSlots)
              .where(eq(agentSlots.attemptId, agentSessions.attemptId)),
          ),
        ),
      ),
  )
  const interrupted: string[] = []
  // One transaction each, so a stream lock is only ever taken last.
  for (const session of running) {
    // The fence refused to start while any slot was held, so these slots are already clear.
    if (await transaction(pool, (client) => interruptLeftRunning(client, session, fence))) {
      interrupted.push(session.attemptId)
    }
  }
  return interrupted
}

/**
 * Interrupts a session the start sweep found running without a slot, only while this worker
 * still holds its lock and the session is still in that turn without a slot: otherwise a
 * replacement may have claimed it since.
 */
async function interruptLeftRunning(
  client: PoolClient,
  session: InterruptedSession,
  fence: SupervisorFence | undefined,
) {
  await requireSupervisorFence(client, fence, 'ownership')
  await lockSessionAttempt(client, session.attemptId, session.jobId)
  const now = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ turnCount: agentSessions.turnCount })
      .from(agentSessions)
      .where(eq(agentSessions.attemptId, session.attemptId))
      .for('update'),
  )
  const slot = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ slot: agentSlots.slotIndex })
      .from(agentSlots)
      .where(eq(agentSlots.attemptId, session.attemptId)),
  )
  const sameTurnWithoutSlot = now[0]?.turnCount === session.turnCount && !slot.length
  if (!sameTurnWithoutSlot) {
    return false
  }
  return interruptSession(client, session)
}

export interface InterruptedSession {
  attemptId: string
  jobId: string
  batchId: string
  turnCount: bigint
}

/**
 * What an interruption changed, so its caller can publish once, last: `processing_changed` when it
 * moved the attempt, `session_changed` when the attempt was already cancelled and only the session
 * settled, `unchanged` when the session was neither running nor cancelling.
 */
export type InterruptOutcome = SessionHint | 'unchanged'

/**
 * Marks one running or cancelling session interrupted, records why and revokes its capability, in
 * the caller's transaction, without publishing.
 */
export async function interruptSessionState(
  client: PoolClient,
  session: InterruptedSession,
): Promise<InterruptOutcome> {
  const changed = await setSessionState(client, session.attemptId, session.jobId, 'interrupted', [
    'running',
    'cancelling',
  ])
  if (!changed) {
    return 'unchanged'
  }
  // A turn that started and was interrupted ends a run of startup timeouts. The crash streak
  // follows the state committed: a turn cancelled meanwhile adds nothing to it.
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ startupTimeouts: 0 })
      .where(eq(agentSessions.attemptId, session.attemptId)),
  )
  await recordCrashStreak(client, session.attemptId, changed)
  await retainSessionFailure(
    client,
    sessionFailure(new NativeSessionError('agent_worker_interrupted'), {
      attemptId: session.attemptId,
      lineageId: session.jobId,
      turn: session.turnCount.toString(),
      stage: 'turn',
    }),
  )
  await revokeSessionCapability(client, session.attemptId)
  return transitionHint('interrupted', changed)
}

/** Interrupts one session as `interruptSessionState` does and publishes; false when unchanged. */
export async function interruptSession(client: PoolClient, session: InterruptedSession) {
  const outcome = await interruptSessionState(client, session)
  if (outcome === 'unchanged') {
    return false
  }
  await publish(client, session.batchId, outcome)
  return true
}

/** Session states with no turn in flight and no slot held. */
const IDLE: SessionStateDto[] = [
  'queued',
  'waiting_input',
  'finished',
  'interrupted',
  'failed',
  'waiting_for_login',
  'resume_unavailable',
]

/**
 * Settles idle sessions whose attempt was cancelled, and queued ones whose attempt was superseded
 * before any claim. Running sessions settle through their own turn.
 */
export async function settleCancelledIdleSessions(pool: Pool, config: ProcessingConfig) {
  const stale = await executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        attemptId: agentSessions.attemptId,
        jobId: processingAttempts.jobId,
        batchId: processingAttempts.batchId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(commands.actorId, config.actorId),
          eq(commands.targetId, config.targetId),
          eq(commands.targetContextId, config.targetContextId),
          or(
            and(
              inArray(agentSessions.sessionState, IDLE),
              eq(processingAttempts.state, 'cancelled'),
            ),
            and(
              eq(agentSessions.sessionState, 'queued'),
              eq(processingAttempts.state, 'superseded'),
            ),
            // A lot group whose last lot left it is over, whatever its idle state.
            and(
              inArray(agentSessions.sessionState, IDLE),
              eq(processingAttempts.state, 'superseded'),
              sql`EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id = ${processingAttempts.id})`,
            ),
          ),
        ),
      ),
  )
  // One transaction each, so a stream lock is only ever taken last.
  for (const session of stale) {
    await transaction(pool, async (client) => {
      const settled = await setSessionState(
        client,
        session.attemptId,
        session.jobId,
        'cancelled',
        IDLE,
      )
      if (settled === 'cancelled') {
        // The attempt was already cancelled or superseded: only the session settled.
        await publish(client, session.batchId, 'session_changed')
      }
    })
  }
  return stale.length
}

/**
 * Re-queues a lineage's latest session when a new inbox item arrives and it is not running.
 * Returns the attempt to wake, or undefined when nothing needs waking.
 */
export async function queueSessionResume(client: PoolClient, given: string) {
  // An item for a lot a group holds wakes the group's session.
  const lineageId = await sessionLineageFor(client, given)
  const planned = await latestSession(client, lineageId)
  if (!planned?.state || !RESUMABLE.includes(planned.state)) {
    return undefined
  }
  // Settlement's locks, in its order: the batch (which also orders this against an ungroup that
  // withdraws the only pending item), the group's jobs, the job and attempt, then the session. A
  // turn that settles meanwhile is then either wholly before the reads below or after the write.
  // A writer holding these rows for long makes this wake give up (`55P03`) and roll back, well
  // inside the statement timeout, so the sweep defers only this lineage.
  await client.query("SELECT set_config('lock_timeout', $1, true)", [`${WAKE_LOCK_TIMEOUT_MS}ms`])
  // TODO(#586): pause and archive aren't checked again under this lock, so a wake selected just before Pause still queues.
  await client.query('SELECT 1 FROM public.capture_batch WHERE id=$1 FOR SHARE', [planned.batchId])
  // A drained profile's session is not resumed; its items stay pending.
  if (await drainFenced(client, planned.actorId, planned.profileId)) {
    return undefined
  }
  await lockSessionAttempt(client, planned.attemptId, lineageId)
  await client.query('SELECT 1 FROM public.agent_session WHERE attempt_id=$1 FOR UPDATE', [
    planned.attemptId,
  ])
  // The plan again from fresh reads: the same latest attempt, still idle, still owed a turn.
  const session = await latestSession(client, lineageId)
  if (
    session?.attemptId !== planned.attemptId ||
    !session.state ||
    !RESUMABLE.includes(session.state)
  ) {
    return undefined
  }
  const group = await lotGroupOfLineage(client, lineageId)
  if (!(await resumeOwed(client, session.attemptId, lineageId, group))) {
    return undefined
  }
  const settled = await setSessionState(client, session.attemptId, lineageId, 'queued', RESUMABLE)
  if (settled === 'cancelled') {
    // The attempt was cancelled or replaced meanwhile: only the session settled.
    await publish(client, session.batchId, 'session_changed')
    return undefined
  }
  if (settled !== 'queued') {
    return undefined
  }
  // Kept so a wake withdrawn before its claim puts the session back as it was.
  await client.query(
    `INSERT INTO public.agent_session_resume(attempt_id,from_state) VALUES($1,$2)
     ON CONFLICT (attempt_id) DO UPDATE SET from_state=EXCLUDED.from_state`,
    [session.attemptId, session.state],
  )
  await publish(client, session.batchId, 'processing_changed')
  return session.attemptId
}

/** The lineage's latest session: its attempt, state and batch. */
async function latestSession(client: PoolClient, lineageId: string) {
  const sessions = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        attemptId: agentSessions.attemptId,
        state: agentSessions.sessionState,
        batchId: processingAttempts.batchId,
        profileId: processingAttempts.profileId,
        actorId: commands.actorId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(eq(agentSessions.sessionLineageId, lineageId))
      .orderBy(sql`${processingAttempts.number} DESC`)
      .limit(1),
  )
  return sessions[0]
}

/** Aborts the turn when its attempt is no longer running, for example after a cancel. */
async function watchAttempt(pool: Pool, attemptId: string, control: AbortController) {
  while (!control.signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, CANCEL_POLL_MS))
    if (control.signal.aborted) {
      return
    }
    try {
      const rows = await executeDatabaseQuery(
        queryDatabase(pool)
          .select({ state: processingAttempts.state })
          .from(processingAttempts)
          .where(eq(processingAttempts.id, attemptId)),
      )
      if (rows[0]?.state !== 'running') {
        control.abort()
      }
    } catch {
      // Database uncertainty stops new provider work, as for earlier profiles.
      control.abort()
    }
  }
}

function inboxText(item: { id: string; seq: bigint; kind: string; payload: unknown }) {
  return `Inbox item ${item.id} (sequence ${item.seq}, ${item.kind}): ${JSON.stringify(item.payload)}`
}

const STYLE_GUIDANCE =
  'Write each Part description you propose in the pattern part_description_style gives, the operator’s saved style. It is still one line of at most 250 characters.'

/** Placed after the app's rules, which the operator's guidance for a step never overrides. */
const STEP_GUIDANCE =
  'Operator guidance for this step: stage_instructions holds the operator’s saved instructions for this step. Follow them after the rules above; where they conflict, the rules above win.'
const BRIEF_STEP_GUIDANCE =
  'Operator guidance for this step: the step_guidance entry in your brief’s human section holds the operator’s saved instructions for this step. Follow them after the rules above and your stage instructions; where they conflict, those win.'

const WEB_ON =
  'Public web pages are allowed in this session: after searching, read pages with WebFetch, where available, or curl, both through the session’s proxy.'
const WEB_OFF =
  'Public web pages are not available in this session: rely on search results and the staged evidence. A WebFetch or curl to a public site is refused.'
const DATASHEETS =
  'Prefer manufacturer datasheets over distributor pages, and take exact values from the datasheet.'

/** Asks for status lines the operator can read; not digest-bound, so new sessions get it. */
export const STATUS_GUIDANCE =
  'Write each status line in plain words about the item, such as “Proposed GE S2CN1 diodes as a 1N4148-class switching diode”, without internal IDs such as proposal, observation or attempt identifiers.'

/** The sealed web research lines for a VM tool session; other sessions have no web access. */
function webGuidance(manifest: SessionInputDto) {
  if (webAccess(manifest.profile_id) !== 'available') {
    return ''
  }
  // An attempt sealed before web research existed runs with both off.
  const web = manifest.web ?? { public_pages: false, prefer_datasheets: false }
  return `${web.public_pages ? WEB_ON : WEB_OFF} ${web.prefer_datasheets ? `${DATASHEETS} ` : ''}`
}

const INBOX_GUIDANCE =
  'Check read_inbox whenever pending_inbox is above zero. An instruction item is the operator’s saved instruction for the batch, or for one evidence group when it names one: follow it from then on; empty text withdraws the earlier one.'
const CATALOGUE_GUIDANCE =
  'Put catalogue values in the proposal’s catalogue block, each with its sources, and with source_kind and agreement when you know them: an existing category, parameter, manufacturer or supplier as the observed reference, or a proposed_new name with a reason when none exists. Only existing references can enter a Part spec; the rest are kept for the operator. When sources disagree on a parameter, give the value you used, the others as alternatives with their sources, and chosen_because. List the category’s mapped templates you found no value for in required_missing, each with why. For an existing category, give the reason you chose it and any alternative you considered; name the nearest existing Part you chose not to reuse in not_reused, with why.'
const BRIEF_GUIDANCE =
  'Your brief is in brief: the batch, the human-provided facts (source "human"; weigh them first), the questions already asked, the evidence you may fetch with the regions earlier stages read, and your stage’s sections. When brief.rest is set, call the tool it names with its arguments, then pass each page’s next_page_token the same way for the next page; read_lot always takes your lot_id. Without page_token or revision the tool returns the current brief and its revision. A page whose newer is set comes from an older brief.'

/** Profiles whose stage packs carry the lead's instructions, the ask and catalogue guidance. */
function packCarriesRules(manifest: ProcessingInputV7Dto) {
  return manifest.profile_id === 'shared-vm-agent/4'
}

/**
 * The opening of a `/7` session: its sealed brief within its budget, and where the rest is. Rules
 * a profile's sealed packs already carry are left out, so the agent reads one version of them.
 */
function stageOpeningText(manifest: ProcessingInputV7Dto, pending: number, attemptId: string) {
  const tool = manifest.stage === 'examine' ? 'read_batch' : 'read_lot'
  const brief = openingBrief(manifest.brief, (page, shown, total) => ({
    shown,
    total,
    tool,
    arguments: {
      ...(manifest.subject_id ? { lot_id: manifest.subject_id } : {}),
      page_token: pageToken({ attemptId, view: 'sealed', digest: manifest.brief.sha256, page }),
    },
  }))
  return JSON.stringify({
    stage: manifest.stage,
    capture_revision: manifest.capture_revision,
    subject_id: manifest.subject_id,
    brief,
    pending_inbox: pending,
    ...(manifest.part_description_style
      ? { part_description_style: manifest.part_description_style }
      : {}),
    instructions: stageInstructions(manifest),
  })
}

/**
 * A `/7` opening's guidance. Under a profile whose packs carry the rules (which tools publish, the
 * lead's work, asking and the catalogue), only the brief, description-style, web, status-line and
 * inbox lines remain. The step guidance line comes last, after every rule.
 */
function stageInstructions(manifest: ProcessingInputV7Dto) {
  const sessionLines =
    `${BRIEF_GUIDANCE} ` +
    (manifest.part_description_style ? `${STYLE_GUIDANCE} ` : '') +
    webGuidance(manifest)
  const guidance = manifest.stage_instructions ? ` ${BRIEF_STEP_GUIDANCE}` : ''
  if (packCarriesRules(manifest)) {
    return `${sessionLines}${STATUS_GUIDANCE} ${INBOX_GUIDANCE}${guidance}`
  }
  return (
    (manifest.stage === 'examine' ? `${LEAD_INSTRUCTIONS} ` : '') +
    sessionLines +
    'Report steps with status, publish proposals with propose, ask questions with ask and keep working. ' +
    `${ASK_GUIDANCE} ${INBOX_GUIDANCE} ${CATALOGUE_GUIDANCE}${guidance}`
  )
}

const GROUP_GUIDANCE =
  'This session serves the lots listed in lots. Read the shared batch facts in brief.shared and each lot’s section in brief.lots. Follow each section’s rest pointer with its lot_id. Name the lot in every proposal and question. Inbox items about one lot carry its lot_id. A lot_left change means stop work on that lot; a match_hold change means stop work on it at the end of this turn until a match item gives its mode. Pass each read_inbox result’s read_token to your next read_inbox.'

function groupOpening(
  text: string,
  lots: readonly LotOpeningInput[] | undefined,
  attemptId: string,
) {
  if (!lots) {
    return text
  }
  const opening = JSON.parse(text) as Record<string, unknown>
  return JSON.stringify({
    ...opening,
    subject_id: null,
    brief: groupBrief(lots, attemptId),
    lots: lots.map((lot) => lot.lotId),
    instructions: `${GROUP_GUIDANCE} ${String(opening.instructions ?? '')}`,
  })
}

/** Exported for tests. A `/7` opening needs the attempt, which its page tokens name. */
export function openingText(
  manifest: SessionInputDto,
  pending: number,
  resumed: boolean,
  attemptId?: string,
) {
  if (resumed) {
    return `You have ${pending} new inbox item(s). Call read_inbox and continue.`
  }
  if (manifest.schema_version === 'bench-intake-input/7') {
    return stageOpeningText(manifest, pending, attemptId ?? fail('session_attempt_required'))
  }
  const media = decodeMediaInputs(
    Buffer.from(manifest.media.manifest, 'utf8'),
    Buffer.from(manifest.media.sha256, 'hex'),
  )
  // A prompt, not retained authority, so plain JSON is enough.
  return JSON.stringify({
    stage: manifest.stage,
    capture_revision: manifest.capture_revision,
    subject_id: manifest.subject_id,
    subject: manifest.subject,
    linked_part: manifest.linked_part,
    defaults: manifest.defaults,
    notes: evidenceNotes(manifest.notes, manifest.batch_id).map((note) => ({
      ...note,
      text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
    })),
    evidence: media.versions.map((version) => ({
      evidence_id: version.evidenceId,
      version_id: version.versionId,
      sha256: version.digest,
      media_type: version.mediaType,
    })),
    pending_inbox: pending,
    // Operator guidance sealed at queue time; kept out of the profile instructions and their digest.
    ...(manifest.part_description_style
      ? { part_description_style: manifest.part_description_style }
      : {}),
    instructions:
      (manifest.stage === 'examine' ? `${LEAD_INSTRUCTIONS} ` : '') +
      (manifest.part_description_style ? `${STYLE_GUIDANCE} ` : '') +
      webGuidance(manifest) +
      'Report steps with status, publish proposals with propose, ask questions with ask and keep working. ' +
      `${STATUS_GUIDANCE} ` +
      `${ASK_GUIDANCE} ` +
      `${INBOX_GUIDANCE} ` +
      CATALOGUE_GUIDANCE +
      (manifest.stage_instructions ? ` ${STEP_GUIDANCE}` : ''),
    // The operator's guidance for this step, sealed at queue time, after the app's rules.
    ...(manifest.stage_instructions ? { stage_instructions: manifest.stage_instructions } : {}),
  })
}

/** The tool profile a session's input must seal: its profile's for `/6`, the stage one for `/7`. */
function sealedToolProfile(manifest: SessionInputDto) {
  return expectedToolProfile(manifest.profile_id, manifest.schema_version)
}

/**
 * A `/7` session's stage pack, checked against the digest its input sealed, as the profile's
 * instructions are; null for `/6`, which has none.
 */
async function sealedStagePack(client: PoolClient, manifest: SessionInputDto) {
  if (manifest.schema_version !== 'bench-intake-input/7') {
    return null
  }
  const rows = await client.query<{ instruction_bytes: Buffer; instruction_digest: Buffer }>(
    `SELECT instruction_bytes,instruction_digest FROM public.processing_stage_instructions
     WHERE profile_id=$1 AND stage=$2`,
    [manifest.profile_id, manifest.stage],
  )
  const pack = rows.rows[0]
  if (
    !pack ||
    pack.instruction_digest.toString('hex') !== manifest.stage_instructions_sha256 ||
    !sha256(pack.instruction_bytes).equals(pack.instruction_digest)
  ) {
    throw new NativeSessionError('agent_input_invalid')
  }
  return pack.instruction_bytes.toString('utf8')
}

async function openQuestions(client: PoolClient, jobId: string) {
  const open = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingQuestions.id })
      .from(processingQuestions)
      .where(and(eq(processingQuestions.jobId, jobId), eq(processingQuestions.state, 'open')))
      .limit(1),
  )
  return open.length > 0
}

/**
 * The state a wake moved the session from, or for a turn's own requeue the one it would have
 * settled in without the inbox.
 */
async function stateBeforeWake(
  client: PoolClient,
  attemptId: string,
  jobId: string,
): Promise<SessionStateDto> {
  const kept = await client.query<{ from_state: SessionStateDto }>(
    'SELECT from_state FROM public.agent_session_resume WHERE attempt_id=$1',
    [attemptId],
  )
  if (kept.rows[0]) {
    return kept.rows[0].from_state
  }
  return (await openQuestionsOf(client, attemptId, jobId)) ? 'waiting_input' : 'finished'
}

/** Open questions of the session: its job's, or for a lot group any of its active lots'. */
async function openQuestionsOf(client: PoolClient, attemptId: string, jobId: string) {
  if (await lotGroupOf(client, attemptId)) {
    return groupOpenQuestions(client, attemptId)
  }
  return openQuestions(client, jobId)
}

/**
 * The input the opening is rendered from: for `/7`, its sealed brief's inline pages without
 * evidence removed since sealing, which never reaches a session. The sealed bytes are unchanged.
 */
export async function openingManifest(client: PoolClient, manifest: SessionInputDto) {
  if (manifest.schema_version !== 'bench-intake-input/7') {
    return manifest
  }
  return { ...manifest, brief: await openingBriefForInput(client, manifest) }
}

async function openingBriefForInput(client: PoolClient, manifest: ProcessingInputV7Dto) {
  const pages = await Promise.all(
    manifest.brief.pages.map(async (page) =>
      page.entries
        ? { ...page, entries: await withoutRemovedMedia(client, manifest.batch_id, page.entries) }
        : page,
    ),
  )
  return { ...manifest.brief, pages }
}

/** The new inbox items a turn's first prompt counts: none when its inbox is withheld. */
async function turnPending(
  client: PoolClient,
  turn: { group: LotGroup | undefined; jobId: string; inboxWithheld: boolean },
) {
  if (turn.inboxWithheld) {
    return 0
  }
  return turn.group
    ? groupPendingInbox(client, turn.group, true)
    : pendingSessionInbox(client, turn.jobId)
}

/** A claim that put its session back without a turn, with the state it settled in. */
function isIdleClaim(claimed: unknown): claimed is readonly ['idle', SessionStateDto] {
  return Array.isArray(claimed)
}

/** Runs one provider turn for a queued session and settles its next state. */
export async function runSessionTurn(
  deps: SessionRunnerDeps,
  attemptId: string,
  signal: AbortSignal,
) {
  const { pool, config, host } = deps

  const claimOnce = () =>
    transaction(pool, async (client) => {
      // First, before any row lock: a worker that lost its lock claims nothing.
      await requireSupervisorFence(client, deps.fence, 'ownership')
      const rows = await executeDatabaseQuery(
        queryDatabase(client)
          .select({
            state: agentSessions.sessionState,
            attemptState: processingAttempts.state,
            turnCount: agentSessions.turnCount,
            startupTimeouts: agentSessions.startupTimeouts,
            lineageId: agentSessions.sessionLineageId,
            providerSessionId: agentSessions.nativeSessionId,
            jobId: processingAttempts.jobId,
            batchId: processingAttempts.batchId,
            inputBytes: processingInputs.manifestBytes,
            inputDigest: processingInputs.manifestDigest,
            instructions: processingProfileRecords.instructionBytes,
            instructionDigest: processingProfileRecords.instructionDigest,
            actorId: commands.actorId,
            targetId: commands.targetId,
            targetContextId: commands.targetContextId,
            archived: captureBatches.archived,
            profileId: processingAttempts.profileId,
          })
          .from(agentSessions)
          .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
          .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
          .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
          .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
          .innerJoin(
            processingProfileRecords,
            eq(processingProfileRecords.id, processingAttempts.profileId),
          )
          .where(eq(agentSessions.attemptId, attemptId)),
      )
      const found = rows[0]
      const group = found ? await lotGroupOf(client, attemptId) : undefined
      if (!found || found.lineageId !== (group ? group.lineageId : found.jobId)) {
        throw new Error('session_not_queued')
      }
      // The retained command, not the workflow that delivered the attempt, binds the account.
      if (
        found.actorId !== config.actorId ||
        found.targetId !== config.targetId ||
        found.targetContextId !== config.targetContextId
      ) {
        throw new Error('session_command_binding_invalid')
      }
      // Capture first: a share lock on the batch orders this claim against a concurrent archive.
      const batch = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ archived: captureBatches.archived })
          .from(captureBatches)
          .where(eq(captureBatches.id, found.batchId))
          .for('share'),
      )
      // A paused batch's sessions stay queued, their inbox kept, until Resume. Read under the
      // batch's share lock, so a Pause or Resume committing now is ordered with this claim.
      const paused = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ batchId: agentBatchPauses.batchId })
          .from(agentBatchPauses)
          .where(eq(agentBatchPauses.batchId, found.batchId)),
      )
      // Archived work does not run; it stays queued and is not woken while archived.
      const held = batch[0].archived
        ? ('archived' as const)
        : paused.length
          ? ('paused' as const)
          : undefined
      const live = found.attemptState !== 'superseded' && found.attemptState !== 'cancelled'
      // A session already running is never waited on: its tool calls hold its row.
      const running = live && (found.state === 'running' || found.state === 'cancelling')
      // Under the drain, work that can't run now is parked instead of waiting for a later wake.
      const drain = live && (await drainFenced(client, config.actorId, found.profileId))
      let row = found
      if (drain && !running) {
        // Then the order every session transition takes (`setSessionState`): a lot group's jobs,
        // the job and attempt, and the session row, each read afresh. A duplicate claim that
        // parked it, or a settlement or cancellation, has committed and is seen, or waits.
        await lockGroupJobs(client, attemptId)
        const { attempt: lockedAttempt } = await lockProcessingAttempt(
          client,
          found.jobId,
          attemptId,
        )
        const locked = await client.query<{
          session_state: SessionStateDto
          turn_count: string
          startup_timeouts: number
          native_session_id: string | null
        }>(
          `SELECT session_state, turn_count::text, startup_timeouts, native_session_id
           FROM public.agent_session WHERE attempt_id=$1 FOR UPDATE`,
          [attemptId],
        )
        row = {
          ...found,
          attemptState: lockedAttempt.state,
          state: locked.rows[0].session_state,
          turnCount: BigInt(locked.rows[0].turn_count),
          startupTimeouts: locked.rows[0].startup_timeouts,
          providerSessionId: locked.rows[0].native_session_id,
        }
      }
      // Parked for the upgrade: never claimed again, whatever changes.
      if (drain && (await sessionParked(client, attemptId))) {
        return 'parked' as const
      }
      const fenced = drain && row.attemptState !== 'superseded' && row.attemptState !== 'cancelled'

      const park = async (reason: ParkReason) => {
        await parkSession(client, attemptId, reason)
        await publish(client, row.batchId, 'session_changed')
        return 'parked' as const
      }

      // Only a queued attempt is parked: a stale claim may find it already running or settled.
      const parkable = fenced && !running && row.state === 'queued'
      if (held) {
        return parkable ? park(held) : held
      }
      const manifest = decodeSessionInput(row.inputBytes, row.inputDigest)
      // No worker runs `shared-vm-agent/2` any more, so whichever worker finds one of its
      // attempts settles it: queued or requeued by a resume, it fails without starting, its
      // history kept, instead of waiting for a worker that will never come.
      if (manifest.profile_id === 'shared-vm-agent/2') {
        // Counted as a turn, so the session's views find this turn's diagnostic. A running
        // session is left as it is, without waiting on its row.
        const retired = running
          ? false
          : await setSessionState(client, attemptId, row.jobId, 'failed', ['queued'], {
              countTurn: true,
            })
        if (retired === 'failed') {
          await retainSessionFailure(
            client,
            sessionFailure(new NativeSessionError('agent_profile_retired'), {
              attemptId,
              lineageId: row.jobId,
              turn: (row.turnCount + 1n).toString(),
              stage: 'startup',
              provider: manifest.agent?.provider ?? null,
              model: manifest.agent?.model ?? null,
            }),
          )
        }
        await publish(client, row.batchId, transitionHint('failed', retired))
        return retired === 'failed' ? ('retired' as const) : ('cancelled' as const)
      }
      // Drain a sealed VM turn on its paired deployment. A VM worker must also leave
      // pre-existing host turns for their original worker.
      if (
        !workerRuns(config.profileId, manifest.profile_id) ||
        (manifest.schema_version === 'bench-intake-input/7' &&
          manifest.profile_id === 'synthetic-session/1' &&
          config.syntheticRoute === 'bridge')
      ) {
        return 'waiting' as const
      }
      if (
        row.instructionDigest.toString('hex') !== manifest.instruction_sha256 ||
        !sha256(row.instructions).equals(row.instructionDigest)
      ) {
        throw new NativeSessionError('agent_input_invalid')
      }
      // The sealed tool profile, and for `/7` the stage pack, are checked as the profile is.
      if (manifest.tool_profile_version !== sealedToolProfile(manifest)) {
        throw new NativeSessionError('agent_input_invalid')
      }
      const stagePack = await sealedStagePack(client, manifest)
      // Superseded before it started (its lot regrouped, or a new attempt replaced it): settle
      // the session and never run it.
      if (row.attemptState === 'superseded' || row.attemptState === 'cancelled') {
        await setSessionState(client, attemptId, row.jobId, 'cancelled', ['queued'])
        await publish(client, row.batchId, 'session_changed')
        return 'cancelled' as const
      }
      if (row.state !== 'queued') {
        throw new Error('session_not_queued')
      }
      // A lot group checks each of its lots: one that can't go on leaves the group, one Match
      // holds waits, and the session runs while any lot can.
      const groupLots = group ? await claimGroupLots(client, group, row.turnCount) : undefined
      if (groupLots?.state === 'cancelled') {
        await setSessionState(client, attemptId, row.jobId, 'cancelled', ['queued'])
        await publish(client, row.batchId, 'processing_changed')
        return 'cancelled' as const
      }
      if (groupLots?.state === 'waiting') {
        if (groupLots.changed) {
          await publish(client, row.batchId, 'processing_changed')
        }
        return 'waiting' as const
      }
      // The claim's prerequisites (`claimGate`): a retired lot's session, or a first turn whose
      // identity broke, is settled for good; Match, a broken identity or Inventory's successors wait.
      const gate = await claimGate(
        client,
        {
          manifest,
          grouped: group !== undefined,
          turnCount: row.turnCount,
          attemptId,
          jobId: row.jobId,
          batchId: row.batchId,
        },
        claimPinnedIdentity,
      )
      if (gate.kind === 'cancel') {
        // TODO(#567): supersedes the attempt before locking its job, so a stale wake holding the job can deadlock with it.
        await supersedeJobAttempts(client, row.jobId)
        await setSessionState(client, attemptId, row.jobId, 'cancelled', ['queued'])
        await publish(client, row.batchId, 'processing_changed')
        return 'cancelled' as const
      }
      if (gate.kind === 'wait') {
        if (gate.repaired) {
          await publish(client, row.batchId, 'processing_changed')
        }
        return fenced && gate.block === 'inventory' ? park('inventory_gate') : ('waiting' as const)
      }
      // A resume with nothing left to do goes back to the state its last turn left it in.
      if (await resumeWithdrawn(client, { ...row, attemptId }, group)) {
        const idle = await stateBeforeWake(client, attemptId, row.jobId)
        const settled = await setSessionState(client, attemptId, row.jobId, idle, ['queued'])
        // The retry it was queued for is abandoned, and with it any run of startup timeouts.
        await executeDatabaseQuery(
          queryDatabase(client)
            .update(agentSessions)
            .set({ startupTimeouts: 0 })
            .where(eq(agentSessions.attemptId, attemptId)),
        )
        await publish(client, row.batchId, transitionHint(idle, settled))
        if (settled === 'cancelled') {
          return 'cancelled' as const
        }
        return ['idle', idle] as const
      }
      // The session's Processing rows before its slot, in the order settlement and a wake take
      // them: the slot's foreign key share-locks the attempt, which must not come before its job.
      await lockSessionAttempt(client, attemptId, row.jobId)
      // Without a free slot the session stays queued; the caller waits and tries again.
      if (!(await claimSessionSlot(client, config, attemptId, deps.turnCapacity))) {
        if (groupLots?.changed) {
          await publish(client, row.batchId, 'processing_changed')
        }
        return undefined
      }
      const state = await setSessionState(client, attemptId, row.jobId, 'running', ['queued'], {
        countTurn: true,
      })
      if (state === 'cancelled') {
        await releaseSessionSlot(client, attemptId)
        await publish(client, row.batchId, 'session_changed')
        return 'cancelled' as const
      }
      if (state !== 'running') {
        throw new Error('session_not_queued')
      }
      // The turn this claim committed, read under the session row's lock: a duplicate workflow
      // may have run and requeued the session since `row` was read.
      const claimedRows = await executeDatabaseQuery(
        queryDatabase(client)
          .select({
            turnCount: agentSessions.turnCount,
            providerSessionId: agentSessions.nativeSessionId,
          })
          .from(agentSessions)
          .where(eq(agentSessions.attemptId, attemptId)),
      )
      const claimedTurn = claimedRows[0].turnCount
      await recordSlotTurn(client, attemptId, claimedTurn)
      // Decided once, under the drain key: a turn claimed under the fence is given no inbox item,
      // and the tool server reads the same record.
      const inboxWithheld = fenced
      if (inboxWithheld) {
        await withholdTurnInbox(client, attemptId, claimedTurn)
      }
      const capability = await issueSessionCapability(client, attemptId)
      const runnableLineages = new Set(
        group ? await deliveryLineages(client, group, row.turnCount > 0n) : [],
      )
      const lots = group ? await memberWork(client, attemptId) : undefined
      const openingLots =
        lots && claimedRows[0].providerSessionId === null
          ? await Promise.all(
              lots.map(async (lot) => ({
                lotId: lot.lotId,
                brief: await openingBriefForInput(client, lot.manifest),
              })),
            )
          : undefined
      await publish(client, row.batchId, 'processing_changed')
      return {
        ...row,
        turnCount: claimedTurn - 1n,
        providerSessionId: claimedRows[0].providerSessionId,
        manifest,
        opening: await openingManifest(client, manifest),
        stagePack,
        capability,
        group,
        // The modes this turn starts owing a continuation for: spent only when it settles having
        // run. A lot group spends only the debts of lots this turn can work on.
        owedAtStart: group
          ? await owedModes(
              client,
              attemptId,
              (await memberWork(client, attemptId))
                .filter((lot) => runnableLineages.has(lot.jobId))
                .map((lot) => lot.lotId),
            )
          : await owedModes(client, attemptId),
        lots,
        openingLots,
        inboxWithheld,
        pending: await turnPending(client, { group, jobId: row.jobId, inboxWithheld }),
      }
    })

  // A claim that finds the actor's slot lock held has rolled back, its rows released, and is
  // tried again like one that found no free slot.
  const claim = async () => {
    try {
      return await claimOnce()
    } catch (error) {
      if (error instanceof SlotLockBusy) {
        return undefined
      }
      throw error
    }
  }

  // A bounded wait: the workflow gives its worker back and the wake sweep starts another.
  const waitUntil = Date.now() + SLOT_WAIT_LIMIT_MS
  let claimed = await claim()
  while (!claimed) {
    await new Promise((resolve) => setTimeout(resolve, SLOT_WAIT_MS))
    if (signal.aborted || Date.now() > waitUntil) {
      return 'queued' as const
    }
    claimed = await claim()
  }
  if (claimed === 'cancelled') {
    return 'cancelled' as const
  }
  if (claimed === 'retired') {
    return 'failed' as const
  }
  if (isIdleClaim(claimed)) {
    return claimed[1]
  }
  if (
    claimed === 'archived' ||
    claimed === 'paused' ||
    claimed === 'waiting' ||
    claimed === 'parked'
  ) {
    return 'queued' as const
  }
  const current = claimed
  // The modes this turn starts owing a continuation for: spent only when it settles having run,
  // so a turn that never reached the provider leaves them owed.
  // The modes this turn starts owing, read in the claim's own transaction.
  let owedAtStart = current.owedAtStart

  // Read lazily, inside the turn's error handling, so a failure here still settles the claim.
  let delivered: bigint | undefined
  // The highest sequence the CLI accepted in turn; acknowledged only when the turn succeeds.
  let accepted = 0n
  // A lot group's deliveries, by lineage, acknowledged per lineage through its accepted prefix.
  const groupDelivery = new GroupDeliveries()
  const resumed = current.providerSessionId !== null
  let diagnostic: SessionFailureDto | undefined
  let diagnosticStage: SessionFailureDto['stage'] = 'startup'
  let providerSessionId = current.providerSessionId
  let cliVersion: string | undefined
  let actualModel = current.manifest.agent?.model

  const captureFailure = (error: unknown, stage = diagnosticStage) =>
    sessionFailure(error, {
      attemptId,
      lineageId: current.jobId,
      turn: (current.turnCount + 1n).toString(),
      stage,
      provider: current.manifest.agent?.provider,
      model: actualModel,
      providerSessionId,
      cliVersion,
    })

  const turn: SessionTurn = {
    onCliVersion: (version) => {
      cliVersion = version
      const selection = current.manifest.agent
      if (selection) {
        deps.onCliVersion?.(selection, version)
      }
    },
    // A `/7` session's system prompt is the profile's instructions followed by its stage pack.
    instructions:
      current.stagePack === null
        ? current.instructions.toString('utf8')
        : `${current.instructions.toString('utf8')}\n\n${current.stagePack}`,
    text: groupOpening(
      openingText(current.opening, current.pending, resumed, attemptId),
      resumed ? undefined : current.openingLots,
      attemptId,
    ),
    resume: current.providerSessionId ?? undefined,
    toolUrl: deps.toolUrl,
    capability: current.capability,
    tools: sessionToolNames(current.manifest),
    // At least once: items stay pending until the session acknowledges them with read_inbox.
    nextDelivery: async () => {
      if (current.inboxWithheld) {
        return undefined
      }
      if (current.group) {
        return nextGroupDelivery(pool, current.group, groupDelivery)
      }
      if (delivered === undefined) {
        const cursor = await pool.query<{ acked_seq: string }>(
          'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
          [current.jobId],
        )
        delivered = BigInt(cursor.rows[0]?.acked_seq ?? '0')
      }
      const after = delivered
      // Given under the batch's share lock, so an ungroup either withdraws it first or keeps it.
      const next = await transaction(pool, async (client) => {
        await lockInboxBatch(client, current.jobId)
        const rows = await executeDatabaseQuery(
          queryDatabase(client)
            .select()
            .from(agentSessionInbox)
            .where(
              and(
                eq(agentSessionInbox.sessionLineageId, current.jobId),
                sql`${agentSessionInbox.seq} > ${after.toString()}::bigint`,
                deliverableInboxItem(),
              ),
            )
            .orderBy(agentSessionInbox.seq)
            .limit(1),
        )
        await releaseInboxItems(
          client,
          rows.map((row) => row.id),
        )
        // Given as read_inbox gives it: no reading of evidence removed since.
        return Promise.all(
          rows.map(async (row) => ({
            ...row,
            payload: await deliverablePayload(client, row.kind, row.payload),
          })),
        )
      })
      if (!next[0]) {
        return undefined
      }
      delivered = next[0].seq
      return { text: inboxText(next[0]), seq: next[0].seq }
    },
    onDelivered: (seq) => {
      if (current.group) {
        groupDelivery.accept(seq)
        return
      }
      if (seq > accepted) {
        accepted = seq
      }
    },
    onStarted: async (started) => {
      diagnosticStage = 'turn'
      providerSessionId = started.providerSessionId
      actualModel = started.actualModel
      return recordSessionProgress(pool, config, attemptId, {
        nativeSessionId: started.providerSessionId,
        actualModel: started.actualModel,
        progress: 'responding',
      })
    },
    onEffortSent: (effort) => recordSentEffort(pool, config, attemptId, effort),
  }

  // One controller per turn: worker shutdown, the attempt leaving `running` or the deadline
  // aborts the child.
  const turnControl = new AbortController()

  const stopTurn = () => turnControl.abort()

  let expired = false
  const turnDeadlineMs = deps.turnDeadlineMs ?? SESSION_TURN_DEADLINE_MS
  const deadline = setTimeout(() => {
    expired = true
    turnControl.abort()
  }, turnDeadlineMs)
  const rawOutputWriter = deps.rawOutputWriter
  // Decided once, before the driver starts: a turn after raw output stopped installs no tap and
  // asks no VM peer for a record.
  const capturesRawOutput = Boolean(deps.onRawOutput || rawOutputWriter?.running())
  const rawOutput = capturesRawOutput
    ? new RawOutputSink(performance.now() + turnDeadlineMs - RAW_OUTPUT_CUTOFF_RESERVE_MS)
    : undefined

  // A shutdown drops the capture; it never waits on it. Registered only with a capture, and
  // removed on every way out, as the worker's shutdown signal outlives its turns.
  const discardRawOutput = () => rawOutput?.discard()

  if (rawOutput) {
    signal.addEventListener('abort', discardRawOutput, { once: true })
  }

  signal.addEventListener('abort', stopTurn, { once: true })
  // A shutdown during the claim already fired; the turn ends before any child starts.
  if (signal.aborted) {
    turnControl.abort()
  }
  const watching = watchAttempt(pool, attemptId, turnControl)
  let next: SessionStateDto
  // The driver found no free runner connection and sent nothing.
  let unstarted = false
  // The provider CLI didn't accept the session's setup in time; nothing was sent to it.
  let startupTimeout = false
  try {
    const cwd = await privateDirectory(join(host.stateRoot, 'sessions', current.jobId))
    const turnNumber = current.turnCount + 1n

    const recordChild = async (child: TurnChild) => {
      try {
        await recordTurnChild(pool, attemptId, turnNumber, child, deps.fence)
      } catch (error) {
        // Settled as the cancellation it is, without waiting for the next poll to see it.
        if (error instanceof TurnAttemptNotRunning) {
          turnControl.abort()
        }
        throw error
      }
    }

    // A Match question or new identity since the claim holds the turn before it is sent. A
    // group's lot held since then keeps its debt: only the lots the turn still works on spend it.
    // A turn's first prompt, built at claim, is built again: a changed inbox count, or for a
    // fresh turn a lot that has left or a photo removed since, puts the turn back, and the next
    // claim builds it from what is current.
    const openingChanged = async (client: PoolClient) => {
      // The count of new inbox items the first prompt gives, fresh or resumed.
      const pending = await turnPending(client, current)
      if (pending !== current.pending) {
        return true
      }
      if (resumed) {
        return false
      }
      const opening = await openingManifest(client, current.manifest)
      if (JSON.stringify(opening) !== JSON.stringify(current.opening)) {
        return true
      }
      if (!current.openingLots) {
        return false
      }
      const members = new Map((await memberWork(client, attemptId)).map((lot) => [lot.lotId, lot]))
      for (const lot of current.openingLots) {
        const member = members.get(lot.lotId)
        if (
          !member ||
          JSON.stringify(await openingBriefForInput(client, member.manifest)) !==
            JSON.stringify(lot.brief)
        ) {
          return true
        }
      }
      return false
    }

    // The runnable lots are read once, and the same set decides the send and the debts spent.
    const holds = async (client: PoolClient) => {
      if (await openingChanged(client)) {
        return true
      }
      if (!current.group) {
        return matchHoldsTurn(client, current, attemptId)
      }
      const lots = await workingLots(client, current.group)
      if (!lots.length) {
        return true
      }
      const owed = new Set(await owedModes(client, attemptId, lots))
      owedAtStart = owedAtStart.filter((id) => owed.has(id))
      return false
    }

    if (await transaction(pool, holds)) {
      throw new SessionCapacityUnavailable()
    }

    // The whole send decision, worked out again at the send under locks held until it has gone:
    // the batch's Capture, the attempt running and holding its slot (as cancellation locks
    // them), then Match allowing it.
    // TODO(#516): Inventory's Research and Images prerequisites are checked at claim, not here.
    const sendGate = (send: () => Promise<void>) =>
      transaction(pool, async (client) => {
        // Capture first, as its edits lock it: a note edit or an archive either commits before
        // this check sees it, or waits until the frame has gone. An archived batch starts nothing.
        const batch = await client.query<{ archived: boolean }>(
          'SELECT archived FROM public.capture_batch WHERE id=$1 FOR SHARE',
          [current.manifest.batch_id],
        )
        if (batch.rows[0]?.archived !== false) {
          throw new SessionCapacityUnavailable()
        }
        try {
          await requireTurnOwned(client, attemptId, turnNumber, deps.fence)
        } catch (error) {
          if (error instanceof TurnAttemptNotRunning) {
            turnControl.abort()
          }
          // A slot another change holds: put the turn back rather than wait on it.
          if ((error as { code?: string }).code === '55P03') {
            throw new SessionCapacityUnavailable()
          }
          throw error
        }
        if (!(await lockMatchRows(client, current, attemptId)) || (await holds(client))) {
          throw new SessionCapacityUnavailable()
        }
        await send()
      })

    const driver = deps.drivers?.[current.manifest.profile_id] ?? builtInDriver(host, current)
    await driver(turn, {
      manifest: current.manifest,
      cwd,
      signal: turnControl.signal,
      identity: { attemptId, turn: turnNumber.toString(), lineage: current.lineageId! },
      recordChild,
      releaseView: (viewSeq) => recordPhotoRelease(pool, attemptId, viewSeq),
      sendGate,
      ...(current.lots ? { lots: current.lots } : {}),
      ...(rawOutput ? { rawOutput } : {}),
    })
    next = 'finished'
  } catch (error) {
    if (error instanceof ResearchReapPendingError) {
      clearTimeout(deadline)
      signal.removeEventListener('abort', stopTurn)
      // A turn whose child isn't confirmed gone keeps no record.
      signal.removeEventListener('abort', discardRawOutput)
      rawOutput?.discard()
      turnControl.abort()
      await watching
      const pendingFailure = captureFailure(new NativeSessionError('agent_reap_pending'), 'reap')
      try {
        await transaction(pool, async (client) => {
          if (await retainSessionFailure(client, pendingFailure)) {
            await publish(client, current.batchId, 'session_changed')
          }
        })
      } catch {
        process.stderr.write(
          JSON.stringify({
            event: 'session_diagnostic_unavailable',
            correlation_id: pendingFailure.correlation_id,
          }) + '\n',
        )
      }
      // The child was not confirmed gone, so the session keeps its slot and stays visible.
      throw error
    }
    // Nothing was sent, so there is no failure to record: the session goes back to the queue.
    unstarted = error instanceof SessionCapacityUnavailable && !turnControl.signal.aborted
    startupTimeout =
      !turnControl.signal.aborted && failureCauseCode(error) === 'agent_admission_timeout'
    if (startupTimeout) {
      // Retained only if the retries are spent: then this is the failure, by its own code.
      diagnostic = captureFailure(new NativeSessionError('agent_admission_timeout'))
    } else if (!unstarted) {
      diagnostic = captureFailure(
        expired && !signal.aborted
          ? new NativeSessionError('agent_timeout')
          : signal.aborted
            ? new NativeSessionError('agent_worker_interrupted')
            : turnControl.signal.aborted
              ? new NativeSessionError('agent_cancelled')
              : error,
      )
    }
    if (unstarted) {
      next = 'queued'
    } else if (error instanceof SessionResumeUnavailable) {
      next = 'resume_unavailable'
    } else if (expired && !signal.aborted) {
      // The child was reaped (an unconfirmed reap throws above), so the slot can be released.
      next = 'failed'
    } else if (turnControl.signal.aborted) {
      next = 'interrupted'
    } else if (
      error instanceof NativeSessionError &&
      (error.code === 'agent_process_failed' || error.code === 'agent_delivery_failed')
    ) {
      // A provider crash is resumable, like a worker restart; refusals are failures.
      next = 'interrupted'
    } else if (error instanceof NativeSessionError && error.code === 'agent_login_required') {
      next = 'waiting_for_login'
    } else {
      next = 'failed'
    }
  }

  clearTimeout(deadline)
  signal.removeEventListener('abort', stopTurn)
  turnControl.abort()
  await watching

  const settle = () =>
    transaction(pool, async (client) => {
      // A worker that lost its lock settles only while no replacement holds it.
      await requireSupervisorFence(client, deps.fence, 'settlement')
      // The batch first, as an ungroup takes it, so a withdrawal it commits is seen below and a
      // withdrawn item doesn't requeue the session. Then job and attempt, as everywhere.
      await client.query('SELECT 1 FROM public.capture_batch WHERE id=$1 FOR SHARE', [
        current.batchId,
      ])
      const locked = await lockSessionAttempt(client, attemptId, current.jobId)
      // A worker that lost its lock may settle after a replacement recovered this turn and started
      // the next one; that turn's state, capability and slot are not this settlement's to change.
      const sessionNow = await executeDatabaseQuery(
        queryDatabase(client)
          .select({
            turnCount: agentSessions.turnCount,
            state: agentSessions.sessionState,
            startupTimeouts: agentSessions.startupTimeouts,
          })
          .from(agentSessions)
          .where(eq(agentSessions.attemptId, attemptId))
          .for('update'),
      )
      const settledTurn = current.turnCount + 1n
      // Nor is a slot a startup check already released for this turn.
      const ownSlot = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ slot: agentSlots.slotIndex })
          .from(agentSlots)
          .where(and(eq(agentSlots.attemptId, attemptId), eq(agentSlots.turn, settledTurn))),
      )
      if (sessionNow[0]?.turnCount !== settledTurn || !ownSlot.length) {
        return { state: sessionNow[0]?.state ?? next, stores: false }
      }
      // A cancelled, superseded or replaced attempt leaves input pending for whatever replaces it.
      const live =
        locked.attempt.state === 'running' &&
        (current.group
          ? await groupLive(client, attemptId)
          : locked.job.current_attempt_id === locked.attempt.id)
      // Under the drain, a turn put back is parked: it never runs on this profile again.
      const fenced = await drainFenced(client, config.actorId, current.manifest.profile_id)
      // An attempt cancelled since the driver gave up settles as a cancellation instead.
      if (unstarted && live) {
        const state = await requeueUnstartedTurn(client, current, attemptId)
        if (fenced && state === 'queued') {
          await parkSession(client, attemptId, 'unstarted')
        }
        return { state, stores: false }
      }
      const startupTimeouts = sessionNow[0].startupTimeouts
      if (startupTimeout && live && startupTimeouts < MAX_STARTUP_RETRIES) {
        const state = await requeueStartupTimeout(client, current, attemptId, startupTimeouts + 1)
        if (fenced && state === 'queued') {
          await parkSession(client, attemptId, 'startup_timeout')
        }
        return { state, stores: true }
      }
      // Cancelled since the CLI timed out: the cancellation is the outcome, not the timeout.
      const retainedFailure = startupTimeout && !live ? undefined : diagnostic
      // A wake's earlier state no longer applies once a turn has run.
      await client.query('DELETE FROM public.agent_session_resume WHERE attempt_id=$1', [attemptId])
      if (next === 'finished' && live) {
        if (current.group) {
          // Only the group's own lineage and lots it still holds: a lot that left took its
          // pending items to its next session, which acknowledges them itself.
          const held = new Set([
            current.group.lineageId,
            ...(await memberWork(client, attemptId)).map((member) => member.jobId),
          ])
          for (const [lineageId, upTo] of groupDelivery.acknowledged()) {
            await acknowledgeGroupLane(
              client,
              current.group.lineageId,
              lineageId,
              upTo,
              held.has(lineageId),
            )
          }
        } else if (accepted > 0n) {
          await acknowledgeSessionInbox(client, current.jobId, accepted)
        }
      }
      // The turn ran in the modes it started owing, so those continuations are spent.
      if (next === 'finished' && live) {
        await markModesContinued(client, attemptId, owedAtStart)
      }
      if (next === 'finished') {
        const pending = current.group
          ? await groupPendingInbox(client, current.group)
          : await pendingSessionInbox(client, current.jobId)
        // Under the drain unread items stay pending and an owed continuation unspent.
        if (pending > 0 && !fenced) {
          next = 'queued'
        } else if (await openQuestionsOf(client, attemptId, current.jobId)) {
          next = 'waiting_input'
        } else if (!fenced && live && (await turnOwed(client, attemptId, current.group))) {
          // A mode this turn acknowledged unlocks work the session hasn't done: it continues
          // once, in the new mode, with no further message.
          next = 'queued'
        }
      }
      // Job and attempt first, then the session row, as the tool handlers lock them.
      const settled = (await setSessionState(client, attemptId, current.jobId, next)) || next
      if (retainedFailure) {
        await retainSessionFailure(client, retainedFailure)
      }
      await revokeSessionCapability(client, attemptId)
      await releaseSessionSlot(client, attemptId)
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(agentSessions)
          // A turn that settled any other way ends a run of startup timeouts.
          .set({ progress: 'settled', finishedAt: new Date(), startupTimeouts: 0 })
          .where(eq(agentSessions.attemptId, attemptId)),
      )
      // The crash streak follows the state settled, not whether its diagnostic was kept.
      await recordCrashStreak(client, attemptId, settled)
      await publish(client, current.batchId, 'processing_changed')
      return { state: settled, stores: true }
    })

  // Whether this settlement's path keeps the turn's record: not a stale or unstarted turn.
  let settlement: { state: SessionStateDto; stores: boolean }
  try {
    settlement = await retryFenceRefusal(
      settle,
      attemptId,
      deps.settlementFenceRetryMs ?? SETTLEMENT_FENCE_RETRY_MS,
    )
  } catch (error) {
    signal.removeEventListener('abort', discardRawOutput)
    rawOutput?.discard()
    throw error
  }
  const settled = settlement.state
  if (rawOutput) {
    // The outcome is settled; the capture can only be kept or lost, never change it. Its work
    // starts only now, so nothing it does can move when settlement runs, and the writer stores
    // it apart from the turn, which returns without waiting for either.
    // A record that would not be kept is never finalized: no stale turn's or dropped record's
    // parsing and redaction competes with the turns.
    // Eligibility first, so only a record the writer's capacity refuses counts as dropped.
    const stored = Boolean(settlement.stores && rawOutput.provider && rawOutputWriter?.accepts())
    const capture =
      signal.aborted || !(stored || deps.onRawOutput)
        ? Promise.resolve(undefined)
        : takeRawOutput(rawOutput)
    if (!(stored || deps.onRawOutput)) {
      rawOutput.discard()
    }
    void capture.finally(() => signal.removeEventListener('abort', discardRawOutput))
    const turn = current.turnCount + 1n
    if (stored && rawOutputWriter && rawOutput.provider) {
      const row = { attemptId, turn, provider: rawOutput.provider, state: settled }
      rawOutputWriter.enqueue({ row, capture, discard: () => rawOutput.discard() })
    }
    if (deps.onRawOutput) {
      const observed = await capture
      try {
        // The observer sees the state settlement committed, not the one classified.
        deps.onRawOutput(observed, { attemptId, turn, next: settled })
      } catch {
        // A failing observer loses only the record; the turn has settled.
      }
    }
  }
  return settled
}

/** Whether Match no longer allows a claimed single-lot `/7` stage turn, checked just before it is sent. */
async function matchHoldsTurn(
  client: PoolClient,
  current: { manifest: SessionInputDto; jobId: string },
  attemptId: string,
) {
  const { manifest } = current
  if (
    manifest.schema_version !== 'bench-intake-input/7' ||
    manifest.subject_id === null ||
    (manifest.stage !== 'research' && manifest.stage !== 'images')
  ) {
    return false
  }
  const gate = await matchGate(
    client,
    manifest.subject_id,
    manifest.stage,
    'match' in manifest ? manifest.match : undefined,
    manifest.schema_version,
    { attemptId, lineageId: current.jobId },
  )
  return !gate.allowed
}

/** The lots of a group whose lineages can take this turn's work. */
async function workingLots(client: PoolClient, group: LotGroup) {
  const runnable = new Set(await deliveryLineages(client, group, true))
  return (await memberWork(client, group.attemptId))
    .filter((lot) => runnable.has(lot.jobId))
    .map((lot) => lot.lotId)
}

/**
 * Shares the Match rows of the turn's lots, which every Match change locks for update first,
 * and the inbox lanes its opening counts.
 * It never waits: a writer holding a row (in whatever order it locks its lots) puts the turn
 * back instead, so the gate can't deadlock with it. Returns whether it holds them.
 */
async function lockMatchRows(
  client: PoolClient,
  current: { manifest: SessionInputDto; group?: LotGroup },
  attemptId: string,
) {
  const lots = current.group
    ? (await memberWork(client, attemptId)).map((member) => member.lotId)
    : current.manifest.subject_id
      ? [current.manifest.subject_id]
      : []
  await client.query('SAVEPOINT match_rows')
  try {
    await client.query(
      'SELECT 1 FROM public.processing_match WHERE lot_id = ANY($1::uuid[]) ORDER BY lot_id FOR SHARE NOWAIT',
      [lots],
    )
    // The inbox lanes the opening counts, which appends lock for update: a group's lineage row
    // and its lots' jobs. A single lot's job is already held by the ownership check.
    if (current.group) {
      await client.query(
        `SELECT 1 FROM public.agent_session_lineage WHERE id=$1 FOR SHARE NOWAIT`,
        [current.group.lineageId],
      )
      await client.query(
        'SELECT 1 FROM public.processing_job WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE NOWAIT',
        [(await memberWork(client, attemptId)).map((member) => member.jobId)],
      )
    }
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') {
      await client.query('ROLLBACK TO SAVEPOINT match_rows')
      return false
    }
    throw error
  }
  return true
}

/**
 * Puts back a claimed turn that sent nothing: queued with the turn count it had before the claim,
 * its capability revoked and its slot released. It joins the back of the queue, so a route whose
 * connections are all busy doesn't hold a free slot back from sessions of other routes. What only
 * a turn that ran changes (the wake's earlier state, acknowledgements, progress) is left as it was.
 */
/** The turn's record, finalized; a failure there loses only the record. */
function takeRawOutput(sink: RawOutputSink): Promise<RawOutputCaptureDto | undefined> {
  return sink.take().catch(() => undefined)
}

async function requeueUnstartedTurn(
  client: PoolClient,
  current: { jobId: string; batchId: string; turnCount: bigint },
  attemptId: string,
) {
  const settled = (await setSessionState(client, attemptId, current.jobId, 'queued')) || 'queued'
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ turnCount: current.turnCount })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
  await revokeSessionCapability(client, attemptId)
  await releaseSessionSlot(client, attemptId)
  await publish(client, current.batchId, transitionHint('queued', settled))
  return settled
}

/**
 * Puts back a turn whose provider CLI didn't start in time: queued at the back of the queue, its
 * capability revoked and its slot released, with the startup timeouts in a row counted. The turn
 * stays counted, since the guest journalled it, so the next turn is a new one. No diagnostic is
 * kept, and the wake's earlier state and acknowledgements are left as they were.
 */
async function requeueStartupTimeout(
  client: PoolClient,
  current: { jobId: string; batchId: string },
  attemptId: string,
  startupTimeouts: number,
) {
  const settled = (await setSessionState(client, attemptId, current.jobId, 'queued')) || 'queued'
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ startupTimeouts })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
  await revokeSessionCapability(client, attemptId)
  await releaseSessionSlot(client, attemptId)
  await publish(client, current.batchId, transitionHint('queued', settled))
  return settled
}

/** The host's own provider driver; it starts host processes, so it records that first. */
function builtInDriver(
  host: NativeAgentHost,
  current: { manifest: SessionInputDto },
): SessionDriver {
  const selection = current.manifest.agent
  if (current.manifest.profile_id !== 'native-agent/2' || !selection) {
    throw new NativeSessionError('agent_input_invalid')
  }
  const native = nativeDriver(host, selection)
  return async (turn, context) => {
    await context.recordChild?.({ kind: 'host' })
    return native(turn, context)
  }
}

/**
 * The deterministic `synthetic-session/1` runner. It calls the same tools as a provider: a status
 * line, a proposal citing the first delivered note, and replies to chat. When nothing has been
 * answered yet it asks one quantity question and ends, so the answer arrives through a resume.
 */
export const syntheticSessionDriver: SessionDriver = async (turn, context) => {
  const client = new Client({ name: 'synthetic-session', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(turn.toolUrl), {
      requestInit: { headers: { Authorization: `Bearer ${turn.capability}` } },
    }),
  )
  await turn.onStarted({
    providerSessionId: `synthetic-${context.manifest.batch_id}`,
    actualModel: 'synthetic',
  })

  const call = async (name: string, args: Record<string, unknown>) => {
    context.signal.throwIfAborted()
    const result = await client.callTool({ name, arguments: args })
    const structured = result.structuredContent as {
      ok: boolean
      view_seq?: string
      items?: { id: string; seq: string; kind: string; payload?: Record<string, unknown> }[]
    }
    // The image is in this turn now, so its view is released, which a `/7` citation needs.
    const content = (result.content ?? []) as { type: string }[]
    const image = content.some((item) => item.type === 'image')
    if (name === 'fetch_evidence' && structured.ok && image && structured.view_seq) {
      await context.releaseView?.(structured.view_seq)
    }
    return structured
  }

  try {
    await syntheticTurn(turn, context, call)
  } finally {
    await closeWithin(client, SYNTHETIC_CLOSE_MS)
  }
}

/** How long a synthetic turn waits for its MCP client to close before going on without it. */
const SYNTHETIC_CLOSE_MS = 5_000

/** Closes an MCP client, giving up after `ms`, so a slow tool server can't hold a turn open. */
export async function closeWithin(client: Client, ms: number) {
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    client.close().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    }),
  ])
  clearTimeout(timer)
}
