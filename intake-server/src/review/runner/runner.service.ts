import type { Pool, PoolClient } from 'pg'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from '#/review/recovery-command.ts'
import { publishManualRun } from '#/review/events.service.ts'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { canonical, strictJson } from '@invimport/contracts/json'
import { database, transaction } from '#/db/database.ts'
import {
  claimDispatch,
  lockRunDispatchDecision,
  lockWorkflowDispatch,
  noteDispatchWait,
  selectCancelledQueuedDispatches,
  selectWorkflowDispatch,
  selectUndeliveredDispatches,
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
  verificationOnlySelection,
  verifyEarlierRun,
} from '#/execution/verification-entry.service.ts'
import { cutoverWriterRefusal } from '#/execution/cutover-policy.service.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { selectedChoices } from '#/execution/effects/effects-recovery.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { resumable } from '#/execution/effects/state-rules.ts'
import { requireDesignatedWriter } from '#/execution/designation.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { deliverCommand } from '#/workers/delivery.service.ts'
import { journalOffers, selectionOffered, type DispatchSelection } from './dispatch-offer.ts'
import {
  isWriterWait,
  waitReason,
  type DispatchAttempt,
  type DispatchWait,
} from './dispatch-wait.ts'

export interface ManualRunnerConfig {
  runnerDatabaseUrl: string
  schedulerDatabaseUrl: string
  applyDatabaseUrl: string
  gateRoot: string
  deploymentId: string
  mediaBlobRoot?: string
  profile: TargetProfile
  /**
   * A verify-only runner for an earlier build after the effects switch: it serves verification
   * dispatches through the read-only entry point and never launches a writer.
   */
  verifyOnly?: true
}

/** Dispatches one delivery pass sends at most. */
const DISPATCHES_PER_PASS = 10

/** The code on a dispatch settled because a cancellation revoked it before it was claimed. */
const DISPATCH_CANCELLED = 'dispatch_cancelled'

/** The code on a dispatch settled because its run no longer offers what it asks for. */
const DISPATCH_NOT_OFFERED = 'dispatch_not_offered'

/** The code on a claimed dispatch whose run isn't complete, for the operator to inspect. */
const INSPECTION_REQUIRED = 'original_run_inspection_required'

const APPLY_INTERRUPTED = 'apply_interrupted_inspect_original_run'

type NeverRuns = typeof DISPATCH_CANCELLED | typeof DISPATCH_NOT_OFFERED

/** One bounded delivery pass. Scheduler ACK grants no physical ownership or new approved scope. */
export async function dispatchManualCommands(
  pool: Pool,
  scheduler: DBOSClient,
  config: ManualRunnerConfig,
) {
  const result = await selectUndeliveredDispatches(pool, config, DISPATCHES_PER_PASS)
  for (const row of result) {
    await deliverCommand(pool, scheduler, row.command_id)
  }
  return result.length
}

/**
 * One pass over every queued dispatch whose run has a cancellation, settling each that will never
 * run (`neverRuns`). It runs from the runner's own loop, so a cancelled dispatch settles and its
 * source is released even while another dispatch holds the queue's only worker. With `failures`,
 * one dispatch's failure is reported under its ID and the pass goes on to the rest; without, it
 * is thrown.
 */
export async function settleRevokedDispatches(
  pool: Pool,
  config: ManualRunnerConfig,
  failures?: KeyedFailureRun,
) {
  let settled = 0
  let after = 0n
  for (;;) {
    // Pages of candidates, so one that stays queued (a recovery chosen after the cancellation,
    // or one that fails) never hides those behind it.
    const page = await selectCancelledQueuedDispatches(pool, config, after, DISPATCHES_PER_PASS)
    for (const dispatch of page) {
      after = dispatch.sequence
      try {
        if (await settleCommandIfNeverRuns(pool, config, dispatch.command_id)) {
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

/**
 * One attempt at a dispatch, run as a durable step. A resumed step is inspection-only once the
 * dispatch was claimed; only a new explicit original-run recovery selection authorizes further
 * attempts. Before the claim, a failure that can pass leaves the dispatch queued and returns
 * `waiting`, so the workflow tries again later; nothing is launched while it fails. A dispatch
 * that will never run (`neverRuns`) is settled, never claimed, and an attempt that sees the
 * runner's stop before its claim claims nothing. After the launch, a dispatch that can't be
 * settled also returns `waiting`, so a later attempt inspects it rather than leaving it running.
 * `checkWriter` checks the designated server's version and its writer; it and `work` are
 * replaceable only by controlled tests.
 */
export async function attemptManualDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  checkWriter: () => Promise<void> = () =>
    requireDesignatedWriter(pool, config.deploymentId, config.profile),
  stopping: () => boolean = () => false,
  work: DispatchWork = DISPATCH_WORK,
): Promise<DispatchAttempt<StockSnapshot>> {
  const writerWait = await writerWaitReason(checkWriter)
  let retained: Retained
  try {
    retained = await transaction(pool, (client) =>
      retainDispatch(client, config, workflowId, payload, writerWait, stopping, work),
    )
  } catch (error) {
    if (waitReason(error) === 'database_unavailable') {
      return { kind: 'waiting', reason: 'database_unavailable' }
    }
    // TODO(#1352): a dispatch claimed by an earlier attempt stays running after this.
    throw error
  }
  if (retained.kind === 'waiting') {
    return { kind: 'waiting', reason: retained.reason }
  }
  if (!retained.launch) {
    return { kind: 'decided', result: await snapshot(pool, retained.runId) }
  }
  const launched = retained
  const applied: Applied = await work.apply(config, launched).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  )

  const inspect = async (client: PoolClient) => {
    await retainDispatch(client, config, workflowId, payload, null, stopping, work)
  }

  try {
    await settleLaunched(pool, launched, applied, inspect)
  } catch (error) {
    if (waitReason(error) === 'database_unavailable') {
      // Still claimed, so the next attempt inspects it and launches nothing.
      return { kind: 'waiting', reason: 'database_unavailable' }
    }
    throw new Error(APPLY_INTERRUPTED, { cause: error })
  }
  if ('error' in applied) {
    throw new Error(APPLY_INTERRUPTED, { cause: applied.error })
  }
  return { kind: 'decided', result: applied.result }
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
) {
  try {
    await transaction(pool, (client) =>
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
    if (!waitReason(error)) {
      await transaction(pool, (client) =>
        settleClaimed(client, launched, 'interrupted', INSPECTION_REQUIRED),
      )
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

/** Runs apply for one claimed non-read-only dispatch; defaults to `superviseApply`. */
export type ManualDispatchApply = (
  config: ManualRunnerConfig,
  runId: string,
  recoveryIds: string[],
) => Promise<StockSnapshot>

/**
 * One attempt that refuses rather than waits: the reason a dispatch would wait is thrown. For
 * callers outside the runner's workflow, such as tests that drive a dispatch directly.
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
  const outcome = await attemptManualDispatch(
    pool,
    config,
    workflowId,
    payload,
    () => requireDesignatedWriter(pool, config.deploymentId, config.profile, send),
    undefined,
    apply ? dispatchWork(apply) : DISPATCH_WORK,
  )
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
  readOnly: boolean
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
  apply(config: ManualRunnerConfig, launched: Launched): Promise<StockSnapshot>
  /** Releases the run's source if its journal is safely settled. */
  release(config: ManualRunnerConfig, authority: RunAuthority): Promise<void>
}

function dispatchWork(apply: ManualDispatchApply = superviseApply): DispatchWork {
  return {
    apply: (config, { readOnly, runId, recoveryIds }) =>
      readOnly ? verifyInProcess(config, runId, recoveryIds) : apply(config, runId, recoveryIds),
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
  verificationOnly: boolean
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
 * Only the dispatch's own workflow `inspects`: to anyone else, a claimed dispatch's apply may be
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
  const verificationOnly = await verificationOnlySelection(
    client,
    seen.row.run_id,
    seen.authority.plan,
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
  return { ...read, verificationOnly, neverRuns: refusal }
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
  } else if (isEffectsPlan(authority.plan)) {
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
  const { row, authority, recoveryIds, verificationOnly } = read
  // Once the target has switched, an earlier run's verification runs read-only in this process,
  // whichever runner holds the workflow; the choice is made under the dispatch row's lock.
  const switched = (await cutoverWriterRefusal(client, authority.plan)) === 'earlier_build_fenced'
  if (config.verifyOnly && !switched) {
    // Before the switch the earlier runner still serves every dispatch, writes included.
    throw new Error('verification_only_runner_not_switched')
  }
  const readOnly = config.verifyOnly || (row.state === 'queued' && verificationOnly && switched)
  const retained = { kind: 'retained' as const, runId: row.run_id, dispatchId: row.id, recoveryIds }
  if (await settleIfNeverRuns(client, read)) {
    return { ...retained, launch: false }
  }
  if (config.verifyOnly && row.state === 'queued' && !verificationOnly) {
    await settleDispatch(client, row, 'interrupted', 'verification_only_runner')
    await publishManualRun(client, row.run_id)
    return { ...retained, launch: false }
  }
  if (row.state !== 'queued') {
    if (row.state === 'running') {
      const over = await nothingLeft(client, authority)
      await settleDispatch(
        client,
        row,
        over ? 'finished' : 'interrupted',
        over ? null : INSPECTION_REQUIRED,
      )
      await publishManualRun(client, row.run_id)
    }
    return { ...retained, launch: false }
  }
  if (writerWait) {
    // A database lost during the check is not recorded: the next attempt checks again.
    if (isWriterWait(writerWait)) {
      const noted = await noteDispatchWait(client, row, writerWait)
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
  return { ...retained, launch: true, readOnly }
}

/**
 * Whether a run found with its dispatch still claimed needs no inspection: it is complete, or it is
 * settled and every step it didn't make never will be.
 */
async function nothingLeft(client: PoolClient, { plan, runId }: RunAuthority) {
  const { state } = await snapshot(client, runId)
  if (state !== 'settled_incomplete' || !isEffectsPlan(plan)) {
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
    if (!(error instanceof Error && error.message === 'source_reserved')) {
      throw error
    }
  } finally {
    await db.close()
  }
}

async function superviseApply(config: ManualRunnerConfig, runId: string, recoveryIds: string[]) {
  const supervised = await startApply({
    databaseUrl: config.applyDatabaseUrl,
    gateRoot: config.gateRoot,
    runId,
    profile: config.profile,
    mediaBlobRoot: config.mediaBlobRoot,
    recoveryIds,
  })
  return supervised.completed
}

/** No physical child or writer claim: the read-only entry point runs in this process. */
async function verifyInProcess(config: ManualRunnerConfig, runId: string, recoveryIds: string[]) {
  const db = database(config.applyDatabaseUrl)
  try {
    return await verifyEarlierRun(
      { pool: db.pool, profile: config.profile, stopped: () => false },
      runId,
      recoveryIds,
    )
  } finally {
    await db.close()
  }
}
