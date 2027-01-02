import type { Pool, PoolClient } from 'pg'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from '#/review/recovery-command.ts'
import { publishManualRun } from '#/review/events.service.ts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { database, transaction } from '#/db/database.ts'
import {
  claimDispatch,
  lockDispatch,
  lockRunDispatchDecision,
  lockWorkflowDispatch,
  noteDispatchWait,
  selectCancelledDispatches,
  selectClaimedDispatches,
  selectWorkflowDispatchState,
  selectDispatch,
  selectLatestDispatchState,
  selectWorkflowDispatch,
  settleDispatch,
  settleRunningDispatch,
} from '#/review/dispatches.repository.ts'
import { selectCommandById } from '#/db/command.repository.ts'
import { selectionRevoked } from '#/execution/cancellation.service.ts'
import type { KeyedFailureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { verifyBytes } from '#/db/authority.ts'
import {
  loadRun,
  snapshot,
  type RunAuthority,
  type StockSnapshot,
} from '#/execution/authority.service.ts'
import { settleRun } from '#/execution/apply.service.ts'
import { startApply } from '#/execution/supervisor.ts'
import {
  selectedChoices,
  supportedVerificationOnly,
} from '#/execution/effects/effects-recovery.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { resumable } from '#/execution/effects/state-rules.ts'
import { requireDesignatedWriter } from '#/execution/designation.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { requireProcessFence, type ProcessFence } from '#/workers/process-lock.service.ts'
import { journalOffers, selectionOffered, type DispatchSelection } from './dispatch-offer.ts'
import {
  isWriterWait,
  waitReason,
  type DispatchAttempt,
  type DispatchWait,
} from './dispatch-wait.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { Refusal } from '#/errors/refusal.ts'
import { ExternalGate, holdWriterUntilCommit } from '#/execution/ownership.service.ts'
import { RunnerLockLostError } from './runner-lock.ts'

export interface ManualRunnerConfig {
  runnerDatabaseUrl: string
  schedulerDatabaseUrl: string
  applyDatabaseUrl: string
  gateRoot: string
  deploymentId: string
  mediaBlobRoot?: string
  profile: TargetProfile
}

/** Dispatches one pass over cancelled runs reads at a time. */
const DISPATCHES_PER_PASS = 10

/** The code on a dispatch settled because a cancellation revoked it before it was claimed. */
const DISPATCH_CANCELLED = 'dispatch_cancelled'

/** The code on a dispatch settled because its run no longer offers what it asks for. */
const DISPATCH_NOT_OFFERED = 'dispatch_not_offered'

/** The code on a dispatch settled, unclaimed, because its attempt failed for good. */
const DISPATCH_REFUSED = 'dispatch_refused'

/** The code on a claimed dispatch whose run isn't complete, for the operator to inspect. */
const INSPECTION_REQUIRED = 'original_run_inspection_required'

const APPLY_INTERRUPTED = 'apply_interrupted_inspect_original_run'

type NeverRuns = typeof DISPATCH_CANCELLED | typeof DISPATCH_NOT_OFFERED

/**
 * One pass over the dispatches a cancellation may have ended, settling each queued one that will
 * never run (`neverRuns`) and each interrupted one it revoked. It runs beside the dispatch loop, so
 * a cancelled run settles and its source is released even while another dispatch waits. With `failures`,
 * one dispatch's failure is reported under its ID and the pass goes on to the rest; without, it
 * is thrown.
 */
export async function settleRevokedDispatches(
  pool: Pool,
  config: ManualRunnerConfig,
  failures?: KeyedFailureRun,
  work: Pick<DispatchWork, 'release'> = DISPATCH_WORK,
) {
  let settled = 0
  let after = 0n
  for (;;) {
    // Pages of candidates, so one that stays queued (a recovery chosen after the cancellation,
    // or one that fails) never hides those behind it.
    const page = await selectCancelledDispatches(pool, config, after, DISPATCHES_PER_PASS)
    for (const dispatch of page) {
      after = dispatch.sequence
      try {
        const ended =
          dispatch.state === 'interrupted'
            ? await settleCancelledInterrupted(pool, config, dispatch.id, work)
            : await settleCommandIfNeverRuns(pool, config, dispatch.command_id)
        if (ended) {
          settled += 1
        }
        failures?.succeeded(dispatch.id)
      } catch (error) {
        if (!failures) {
          throw error
        }
        failures.failed(dispatch.id, { dispatch_id: dispatch.id, error })
      }
    }
    if (page.length < DISPATCHES_PER_PASS) {
      return settled
    }
  }
}

/**
 * Ends a run that needed checking, by a cancellation newer than what its latest dispatch selected:
 * an older one never ends a later resume. Its source is released where its journal is settled. A
 * resume's own command isn't read, as it may be what was refused.
 */
async function settleCancelledInterrupted(
  pool: Pool,
  config: ManualRunnerConfig,
  dispatchId: string,
  work: Pick<DispatchWork, 'release'>,
) {
  return transaction(pool, async (client) => {
    const [seen] = await selectDispatch(client, dispatchId)
    if (!seen) {
      return false
    }
    await lockRunDispatchDecision(client, seen.runId)
    // Read under the decision lock, where no resume can be chosen.
    const [latest] = await selectLatestDispatchState(client, seen.runId)
    if (latest?.sequence !== seen.sequence || latest.state !== 'interrupted') {
      return false
    }
    const recoveryIds = strictJson(seen.recoveryBytes.toString('utf8')) as string[]
    if (!(await selectionRevoked(client, seen.runId, recoveryIds))) {
      return false
    }
    await work.release(config, await loadRun(client, seen.runId))
    await settleDispatch(client, seen, 'finished', DISPATCH_CANCELLED)
    await publishManualRun(client, seen.runId)
    return true
  })
}

async function settleCommandIfNeverRuns(pool: Pool, config: ManualRunnerConfig, commandId: string) {
  const command = (await selectCommandById(pool, commandId))[0]
  const payload: unknown = strictJson(command.payloadBytes.toString('utf8'))
  return transaction(pool, async (client) => {
    return settleIfNeverRuns(
      client,
      await readDispatch(client, config, command.workflowId, payload, false),
    )
  })
}

/** How an attempt is made; a test replaces only what it controls. */
export interface AttemptOptions {
  /** Checks the designated server's version and its writer. */
  checkWriter?: () => Promise<void>
  stopping?: () => boolean
  work?: DispatchWork
  /** The runner's lock, which every claim needs; absent only in tests without a runner. */
  fence?: ProcessFence
  /** Ends a running apply at its next step; aborted before its child is forked, there is none. */
  halt?: AbortSignal
}

/**
 * One attempt at a dispatch. A claimed one is only inspected: only a new explicit original-run
 * recovery selection authorizes further attempts. Before the claim, a failure that can pass leaves
 * the dispatch queued and returns `waiting`, so the runner tries again later; nothing is launched
 * while it fails. A dispatch that will never run (`neverRuns`) is settled, never claimed, and an
 * attempt that sees the runner's stop before its claim claims nothing. After the launch, a dispatch
 * that can't be settled also returns `waiting`, so a later attempt inspects it rather than leaving
 * it running. Anything else is thrown, for `settleFailedDispatch`.
 */
export async function attemptManualDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  options: AttemptOptions = {},
): Promise<DispatchAttempt<StockSnapshot>> {
  const {
    checkWriter = () => requireDesignatedWriter(pool, config.deploymentId, config.profile),
    stopping = () => false,
    work = DISPATCH_WORK,
    fence,
    halt,
  } = options
  let retained: Retained
  try {
    const [dispatch] = await selectWorkflowDispatchState(pool, workflowId)
    // Only a claim needs the writer: a claimed dispatch is inspected whatever its state.
    const wait = dispatch?.state === 'queued' ? await claimWait(config, checkWriter) : null
    retained = await transaction(pool, async (client) => {
      await requireProcessFence(client, fence, 'ownership')
      return retainDispatch(client, config, workflowId, payload, wait, stopping, work)
    })
  } catch (error) {
    if (waitReason(error) === 'database_unavailable') {
      return { kind: 'waiting', reason: 'database_unavailable' }
    }
    throw error
  }
  if (retained.kind === 'waiting') {
    return { kind: 'waiting', reason: retained.reason }
  }
  if (!retained.launch) {
    return { kind: 'decided', result: await snapshot(pool, retained.runId) }
  }
  const launched = retained
  const applied: Applied = await work.apply(config, launched, halt).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  )

  const inspect = async (client: PoolClient) => {
    await retainDispatch(client, config, workflowId, payload, null, stopping, work)
  }

  try {
    await settleLaunched(pool, launched, applied, inspect, fence)
  } catch (error) {
    if (waitReason(error) === 'database_unavailable') {
      // Still claimed, so the next attempt inspects it and launches nothing.
      return { kind: 'waiting', reason: 'database_unavailable' }
    }
    if (error instanceof RunnerLockLostError) {
      throw error
    }
    throw new Error(APPLY_INTERRUPTED, { cause: error })
  }
  if ('error' in applied) {
    throw new Error(APPLY_INTERRUPTED, { cause: applied.error })
  }
  return { kind: 'decided', result: applied.result }
}

/** Why nothing may be claimed now, or null: the writer isn't ready, or a dead runner's claim is left. */
async function claimWait(
  config: ManualRunnerConfig,
  checkWriter: () => Promise<void>,
): Promise<DispatchWait | null> {
  const wait = await writerWaitReason(checkWriter)
  if (wait) {
    return wait
  }
  return (await new ExternalGate(config.gateRoot).claimHeld()) ? 'writer_claim_held' : null
}

/** What a settlement needs before it may commit. */
type Permit = (client: PoolClient) => Promise<void>

/**
 * Settles a dispatch whose attempt failed for good: unclaimed, as refused with nothing sent, and
 * claimed, by its run's journal, or for the operator to inspect if that can't be read. A run whose
 * journal is settled gives up the source a refused resume had taken. One settled already is left as
 * it is.
 */
export async function settleFailedDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  { id, runId }: { id: string; runId: string },
  permit: Permit,
  work: Pick<DispatchWork, 'release'> = DISPATCH_WORK,
) {
  /** What `work` gives, or null, logged, if it fails for good; a failure that passes is thrown. */
  const orNull = async <T>(work: () => Promise<T>) => {
    try {
      return await work()
    } catch (error) {
      if (waitReason(error)) {
        throw error
      }
      log.error({ event: 'manual_dispatch_settle_failed', run_id: runId, dispatch_id: id, error })
      return null
    }
  }

  // Read apart, since a statement that fails would end the settlement's transaction too.
  const read = await orNull(() =>
    transaction(pool, async (client) => {
      const authority = await loadRun(client, runId)
      return { authority, over: await nothingLeft(client, authority) }
    }),
  )
  await transaction(pool, async (client) => {
    await permit(client)
    await lockRunDispatchDecision(client, runId)
    const [seen] = await selectDispatch(client, id)
    if (read && (seen?.state === 'queued' || seen?.state === 'running')) {
      // On its own connection, so what it refuses leaves this settlement whole. Before the dispatch
      // row is locked, since it locks the target.
      await orNull(() => work.release(config, read.authority))
    }
    const [dispatch] = await lockDispatch(client, id)
    if (dispatch?.state !== 'queued' && dispatch?.state !== 'running') {
      return
    }
    if (dispatch.state === 'queued') {
      await settleDispatch(client, { id }, 'interrupted', DISPATCH_REFUSED)
    } else {
      await settleInspected(client, { id }, read?.over ?? false)
    }
    await publishManualRun(client, runId)
  })
}

/** An apply child may still send for the deployment, so nothing claimed can be inspected yet. */
export class WriterBusyError extends IntakeError {
  readonly code = 'apply_writer_busy'

  constructor() {
    super('apply_writer_busy')
    this.name = 'WriterBusyError'
  }
}

/**
 * Inside a transaction: this is still the deployment's runner, and no apply child holds the
 * writer's lock or can take it before this commits. A child takes the lock and then checks that its
 * work is still wanted, so either it sees what this commits or this waits for it.
 */
export function inspectionPermit(config: ManualRunnerConfig, fence?: ProcessFence): Permit {
  return async (client) => {
    await requireProcessFence(client, fence, 'ownership')
    if (!(await holdWriterUntilCommit(client, config.deploymentId))) {
      throw new WriterBusyError()
    }
  }
}

/**
 * Inspects every dispatch an earlier runner left claimed, in order, once nothing of it can still
 * send. Rejects with `WriterBusyError` while an apply child may, or as the database is lost; the
 * runner then tries again.
 */
export async function inspectClaimedDispatches(
  pool: Pool,
  config: ManualRunnerConfig,
  { fence, work = DISPATCH_WORK }: Pick<AttemptOptions, 'fence' | 'work'> = {},
) {
  const permit = inspectionPermit(config, fence)
  for (const claimed of await selectClaimedDispatches(pool, config)) {
    try {
      const payload: unknown = strictJson(claimed.payloadBytes.toString('utf8'))
      await transaction(pool, async (client) => {
        await permit(client)
        await retainDispatch(client, config, claimed.workflowId, payload, null, () => true, work)
      })
    } catch (error) {
      const passes = error instanceof WriterBusyError || error instanceof RunnerLockLostError
      if (passes || waitReason(error)) {
        throw error
      }
      log.error({
        event: 'manual_dispatch_failed',
        run_id: claimed.runId,
        dispatch_id: claimed.id,
        error,
      })
      await settleFailedDispatch(pool, config, claimed, permit, work)
    }
  }
}

/**
 * Settles a launched dispatch: finished if apply returned, by `inspect` if it failed. A failure to
 * settle is thrown; one that won't pass first leaves the dispatch to the operator, since inspecting
 * it again would fail the same way.
 */
async function settleLaunched(
  pool: Pool,
  launched: Launched,
  applied: Applied,
  inspect: (client: PoolClient) => Promise<void>,
  fence: ProcessFence | undefined,
) {
  // Its child is gone, so a runner that lost its lock may still settle it, unless another has it.
  const settle = (work: (client: PoolClient) => Promise<void>) =>
    transaction(pool, async (client) => {
      await requireProcessFence(client, fence, 'settlement')
      await work(client)
    })

  try {
    await settle((client) =>
      'error' in applied ? inspect(client) : settleClaimed(client, launched, 'finished', null),
    )
  } catch (error) {
    log.error({
      event: 'manual_dispatch_settle_failed',
      run_id: launched.runId,
      dispatch_id: launched.dispatchId,
      error,
      ...('error' in applied ? { apply_error: applied.error } : {}),
    })
    if (!waitReason(error) && !(error instanceof RunnerLockLostError)) {
      await settle((client) => settleClaimed(client, launched, 'interrupted', INSPECTION_REQUIRED))
    }
    throw error
  }
}

async function settleClaimed(
  client: PoolClient,
  launched: Launched,
  state: 'finished' | 'interrupted',
  code: string | null,
) {
  const changed = await settleRunningDispatch(client, launched, state, code)
  if (changed.rowCount) {
    await publishManualRun(client, launched.runId)
  }
}

/** Runs apply for one claimed dispatch; defaults to `superviseApply`. */
export type ManualDispatchApply = (
  config: ManualRunnerConfig,
  runId: string,
  recoveryIds: string[],
  dispatchId: string,
  halt?: AbortSignal,
) => Promise<StockSnapshot>

/**
 * One attempt that refuses rather than waits: the reason a dispatch would wait is thrown. For
 * callers outside the runner, such as tests that drive a dispatch directly.
 * `send` is the identity read's transport seam, and `apply` replaces `superviseApply` for
 * controlled tests only.
 */
export async function executeManualDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  send?: typeof fetch,
  apply?: ManualDispatchApply,
) {
  const outcome = await attemptManualDispatch(pool, config, workflowId, payload, {
    checkWriter: () => requireDesignatedWriter(pool, config.deploymentId, config.profile, send),
    ...(apply ? { work: dispatchWork(apply) } : {}),
  })
  if (outcome.kind === 'waiting') {
    throw new Error(outcome.reason)
  }
  return outcome.result
}

/** The writer check's wait reason, or `null` once it passes; a permanent refusal is thrown. */
async function writerWaitReason(checkWriter: () => Promise<void>) {
  try {
    await checkWriter()
    return null
  } catch (error) {
    const reason = waitReason(error)
    if (!reason) {
      throw error
    }
    // TODO(#1480): the cause is dropped, so the log can't tell a timeout from a refused reply.
    return reason
  }
}

interface Launched {
  kind: 'retained'
  launch: true
  runId: string
  dispatchId: string
  recoveryIds: string[]
}

type Retained =
  | { kind: 'waiting'; reason: DispatchWait }
  | { kind: 'retained'; launch: false; runId: string; dispatchId: string; recoveryIds: string[] }
  | Launched

/** What a launched dispatch's apply came to. */
type Applied = { result: StockSnapshot } | { error: unknown }

/** What an attempt does with apply's own role, outside the runner's connection. */
export interface DispatchWork {
  /** Applies a claimed dispatch; resolves or rejects only once nothing of it can still send. */
  apply(config: ManualRunnerConfig, launched: Launched, halt?: AbortSignal): Promise<StockSnapshot>
  /** Releases the run's source if its journal is safely settled. */
  release(config: ManualRunnerConfig, authority: RunAuthority): Promise<void>
}

function dispatchWork(apply: ManualDispatchApply = superviseApply): DispatchWork {
  return {
    apply: (config, { runId, recoveryIds, dispatchId }, halt) =>
      apply(config, runId, recoveryIds, dispatchId, halt),
    release: releaseSettledSource,
  }
}

const DISPATCH_WORK = dispatchWork()

interface CheckedDispatch {
  row: Awaited<ReturnType<typeof lockWorkflowDispatch>>[number]
  authority: RunAuthority
  recoveryIds: string[]
}

interface ReadDispatch extends CheckedDispatch {
  /** Why it is queued and will never run, with its settled source already released. */
  neverRuns: NeverRuns | null
}

/**
 * Takes the run's dispatch-decision lock, then locks the workflow's dispatch and checks it against
 * its command and run; a mismatch is refused. The source of a dispatch that will never run, or
 * that `inspects` finds claimed, is released between the two where its journal is settled, so the
 * target is never locked while the dispatch row is held. Under the decision lock a queued dispatch
 * stays queued and its revocation cannot change.
 *
 * Only the dispatch's own attempt `inspects`: to anyone else, a claimed dispatch's apply may be
 * starting now, and it needs the source.
 */
async function readDispatch(
  client: PoolClient,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  inspects: boolean,
  work: DispatchWork = DISPATCH_WORK,
): Promise<ReadDispatch> {
  // The payload's run is checked against the dispatch below; a false one is refused there.
  await lockRunDispatchDecision(client, payloadRunId(payload))
  const seen = await checkedDispatch(
    client,
    config,
    payload,
    await selectWorkflowDispatch(client, workflowId),
  )
  const verificationOnly = await supportedVerificationOnly(
    client,
    seen.row.run_id,
    seen.recoveryIds,
  )
  // Decided once: a journal an earlier apply child still moves on after this is apply's to refuse.
  const refusal =
    seen.row.state === 'queued' ? await neverRuns(client, seen, verificationOnly) : null
  if (refusal || (inspects && seen.row.state === 'running')) {
    // A claimed one's apply may have ended before its own release. No other dispatch of the run can
    // need the source: the run offers no new start or recovery while its latest dispatch is
    // active, and checks that under the decision lock.
    await work.release(config, seen.authority)
  }
  const read = await checkedDispatch(
    client,
    config,
    payload,
    await lockWorkflowDispatch(client, workflowId),
  )
  return { ...read, neverRuns: refusal }
}

/**
 * Why a queued dispatch will never run, or `null` while it may: a cancellation revoked it, or its
 * run no longer offers what it asks for. Nothing would deliver it again, so it must be settled.
 */
async function neverRuns(
  client: PoolClient,
  { row, authority, recoveryIds }: CheckedDispatch,
  verificationOnly: boolean,
): Promise<NeverRuns | null> {
  if (await selectionRevoked(client, row.run_id, recoveryIds)) {
    return DISPATCH_CANCELLED
  }
  let selection: DispatchSelection = 'other'
  if (verificationOnly) {
    selection = 'checks'
  } else {
    selection = await selectedChoices(client, row.run_id, authority.plan, recoveryIds)
  }
  // The journal is read only when it decides: a cancellation waits for this lock.
  const offered =
    selectionOffered(selection) ?? journalOffers((await snapshot(client, row.run_id)).state)
  return offered ? null : DISPATCH_NOT_OFFERED
}

function payloadRunId(payload: unknown) {
  const runId = (payload as { runId?: unknown } | null)?.runId
  if (typeof runId !== 'string') {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  return runId
}

async function checkedDispatch(
  client: PoolClient,
  config: ManualRunnerConfig,
  payload: unknown,
  result: Awaited<ReturnType<typeof lockWorkflowDispatch>>,
): Promise<CheckedDispatch> {
  const row = result[0]
  if (!row) {
    throw new Error('manual_dispatch_authority_missing')
  }
  verifyBytes(row.payload_bytes, row.payload_digest)
  verifyBytes(row.recovery_bytes, row.recovery_digest)
  const authority = await loadRun(client, row.run_id)
  if (
    row.command_actor !== row.actor_id ||
    row.actor_id !== authority.actorId ||
    row.target_id !== config.profile.targetId ||
    row.target_context_id !== config.profile.contextId ||
    authority.plan.deploymentId !== config.deploymentId ||
    row.handler_version !== authority.plan.build ||
    row.queue_name !== DISPATCH_QUEUE ||
    canonical(payload) !== row.payload_bytes.toString('utf8')
  ) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  const recovery: unknown = strictJson(row.recovery_bytes.toString('utf8'))
  if (!Array.isArray(recovery) || recovery.some((value) => typeof value !== 'string')) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  const recoveryIds = recovery as string[]
  const approvalDigest = authority.planDigest
  const expected = recoveryIds.length
    ? {
        runId: row.run_id,
        approvalId: authority.approvalId,
        planDigest: approvalDigest,
        dispatchId: row.id,
        recoveryIds,
      }
    : { runId: row.run_id, approvalId: authority.approvalId, planDigest: approvalDigest }
  if (
    canonical(expected) !== row.payload_bytes.toString('utf8') ||
    (recoveryIds.length
      ? row.kind !== RECOVERY_KIND || row.workflow_id !== recoveryWorkflowId(row.id)
      : row.kind !== 'apply' || row.command_id !== authority.commandId)
  ) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  return { row, authority, recoveryIds }
}

/** Settles a queued dispatch that will never run, launching nothing. */
async function settleIfNeverRuns(client: PoolClient, read: ReadDispatch) {
  if (!read.neverRuns) {
    return false
  }
  await settleDispatch(client, read.row, 'finished', read.neverRuns)
  await publishManualRun(client, read.row.run_id)
  return true
}

/** Under the dispatch row's lock: refuses, settles, waits or claims the dispatch. */
async function retainDispatch(
  client: PoolClient,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  writerWait: DispatchWait | null,
  stopping: () => boolean,
  work: DispatchWork,
): Promise<Retained> {
  const read = await readDispatch(client, config, workflowId, payload, true, work)
  const { row, authority, recoveryIds } = read
  const retained = { kind: 'retained' as const, runId: row.run_id, dispatchId: row.id, recoveryIds }
  if (await settleIfNeverRuns(client, read)) {
    return { ...retained, launch: false }
  }
  if (row.state !== 'queued') {
    if (row.state === 'running') {
      await settleInspected(client, row, await nothingLeft(client, authority))
      await publishManualRun(client, row.run_id)
    }
    return { ...retained, launch: false }
  }
  if (writerWait) {
    // A database lost during the check is not recorded: the next attempt checks again. A left host
    // claim means the writer check passed, so its reason no longer holds.
    if (isWriterWait(writerWait) || writerWait === 'writer_claim_held') {
      const reason = isWriterWait(writerWait) ? writerWait : null
      const noted = await noteDispatchWait(client, row, reason)
      if (noted.rowCount) {
        await publishManualRun(client, row.run_id)
      }
    }
    return { kind: 'waiting', reason: writerWait }
  }
  if (stopping()) {
    return { kind: 'waiting', reason: 'runner_stopping' }
  }
  await claimDispatch(client, row, 'running')
  await publishManualRun(client, row.run_id)
  return { ...retained, launch: true }
}

function settleInspected(client: PoolClient, row: { id: string }, over: boolean) {
  return over
    ? settleDispatch(client, row, 'finished', null)
    : settleDispatch(client, row, 'interrupted', INSPECTION_REQUIRED)
}

/**
 * Whether a run found with its dispatch still claimed needs no inspection: it is complete, or it is
 * settled and every step it didn't make never will be.
 */
async function nothingLeft(client: PoolClient, { plan, runId }: RunAuthority) {
  const { state } = await snapshot(client, runId)
  if (state !== 'settled_incomplete') {
    return state === 'settled_complete'
  }
  return !(await supportedStates(client, runId, plan)).some(resumable)
}

/**
 * Releases the run's source as apply does once its journal is safely settled, with apply's own
 * role; a source another run has reserved since is left alone.
 */
async function releaseSettledSource(config: ManualRunnerConfig, authority: RunAuthority) {
  const db = database(config.applyDatabaseUrl)
  try {
    await settleRun(db.pool, authority)
  } catch (error) {
    if (!(error instanceof Refusal && error.code === 'source_reserved')) {
      throw error
    }
  } finally {
    await db.close()
  }
}

async function superviseApply(
  config: ManualRunnerConfig,
  runId: string,
  recoveryIds: string[],
  dispatchId: string,
  halt?: AbortSignal,
) {
  const input = {
    databaseUrl: config.applyDatabaseUrl,
    gateRoot: config.gateRoot,
    runId,
    profile: config.profile,
    mediaBlobRoot: config.mediaBlobRoot,
    recoveryIds,
    dispatchId,
  }
  return (await startApply(input, halt)).completed
}
