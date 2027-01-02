import type { Pool, PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import { failureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { requireDesignatedWriter } from '#/execution/designation.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { roundFiles } from '#/execution/record-files/due-files.service.ts'
import {
  endRequest,
  latestRequest,
  noteWait,
  putBackRequest,
  requestFiles,
  takeUpRequest,
} from '#/execution/record-files/record-file-requests.service.ts'
import { latestFiles, runFiles } from '#/execution/record-files/record-files.service.ts'
import type { RecordFilesResult } from '#/execution/record-files/record-files-apply.service.ts'
import type { RecordFileEnd } from '#/execution/schema.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { APPLY_NOT_STARTED, startRecordFiles } from '#/execution/supervisor.ts'
import { lockRunDispatchDecision, selectWaitingDispatch } from '#/review/dispatches.repository.ts'
import { publishManualRun } from '#/review/events.service.ts'
import {
  selectPreparationArchive,
  selectPreparationBasis,
} from '#/review/preparation/preparations.repository.ts'
import {
  selectNextRecordFileRound,
  selectSendingRequests,
  type RecordFileRound,
} from '#/review/record-file-rounds.repository.ts'
import { clock, sleep } from '#/time/clock.ts'
import { requireProcessFence, type ProcessFence } from '#/workers/process-lock.service.ts'
import { isWriterWait, retryDelayMs, waitReason } from './dispatch-wait.ts'
import type { RunnerLifecycle } from './runner-lifecycle.ts'
import { RunnerLockLostError } from './runner-lock.ts'
import type { ManualRunnerConfig } from './runner.service.ts'
import type { WriterTurns } from './writer-turns.ts'

/** How often files being sent are checked for a waiting dispatch or a stop. */
const POLL_MS = 500

/** The apply child sending one round's files. */
export interface FilesChild {
  completed: Promise<RecordFilesResult>
  /** Tells it to end after the request it has out. */
  stop(): Promise<unknown>
}

export interface RecordFilesPass {
  pool: Pool
  config: ManualRunnerConfig
  /** Whether the runner is stopping. */
  stopping: () => boolean
  /** The designated writer's identity check and the child, replaceable only by controlled tests. */
  checkWriter?: () => Promise<void>
  start?: (input: Parameters<typeof startRecordFiles>[0], halt?: AbortSignal) => Promise<FilesChild>
  /** The runner's lock, which taking up a request needs; absent only in tests without a runner. */
  fence?: ProcessFence
  /** Ends a child at its next step; aborted before it is forked, there is none. */
  halt?: AbortSignal
}

/** The runner's passes, and the check they share with its dispatches. */
export interface RecordFilesPasses {
  /** Starts the next pass, if one may start now. */
  next(): void
  /** The writer check a dispatch makes. Once it passes, files waiting on it needn't wait longer. */
  checkForDispatch(): Promise<void>
}

/**
 * Starts one pass in the background whenever the turn is free, so the runner's loop never waits for
 * files. After a pass that failed it waits, as long as a dispatch would, so a server that is down
 * isn't asked at every turn of the loop.
 */
export function recordFilesPasses(
  turns: WriterTurns,
  lifecycle: Pick<RunnerLifecycle, 'track' | 'fail'>,
  pass: RecordFilesPass,
): RecordFilesPasses {
  const passes = failureRun({
    failed: 'manual_record_files_pass_failed',
    recovered: 'manual_record_files_pass_recovered',
  })

  let failures = 0
  let retryAt = -Infinity

  const next = () => {
    const started =
      pass.stopping() || clock.now() < retryAt
        ? null
        : turns.files((stop) => sendNextRecordFiles(pass, stop))
    if (started) {
      void lifecycle.track(() =>
        started.then(
          () => {
            failures = 0
            passes.succeeded()
          },
          (error: unknown) => {
            if (error instanceof RunnerLockLostError) {
              lifecycle.fail(error)
            }
            retryAt = clock.now() + retryDelayMs(failures)
            failures += 1
            passes.failed({ error })
          },
        ),
      )
    }
  }

  const checkForDispatch = async () => {
    await requireWriter(pass)
    failures = 0
    retryAt = -Infinity
  }

  return { next, checkForDispatch }
}

const requireWriter = ({ pool, config, checkWriter }: RecordFilesPass) =>
  checkWriter?.() ?? requireDesignatedWriter(pool, config.deploymentId, config.profile)

interface TakenRound {
  round: RecordFileRound
  requestId: string
}

/**
 * Takes up the next round whose files are due and sends them, or ends its request when there is
 * nothing to send. It runs outside any dispatch, so nothing waits for it: a queued dispatch, the
 * operator's stop and the runner's own each end the child after the request it has out. Returns
 * whether a round was due. Rejects when the writer check can't pass, a host claim was left behind or
 * the database can't be read for now, with the round's request still queued and, for the writer, saying why.
 */
export async function sendNextRecordFiles(
  pass: RecordFilesPass,
  stop: AbortSignal,
): Promise<boolean> {
  const { pool, config } = pass
  if ((await selectWaitingDispatch(pool, config)).length) {
    return false
  }
  const { rows } = await selectNextRecordFileRound(pool, config)
  if (!rows[0]) {
    return false
  }
  const runId = rows[0].run_id
  // Asked outside a transaction, and only for a round with files to send.
  if (!(await endOr(pass, runId, async () => true))) {
    return true
  }
  const accepted = await writerAccepted(pass, runId).catch(async (error: Error) => {
    if (isWriterWait(error.message)) {
      await recordWait(pass, runId, error.message)
    }
    throw error
  })
  if (await new ExternalGate(config.gateRoot).claimHeld()) {
    // No child of this runner's has it now, so a dead runner left it and no child could start.
    await recordWait(pass, runId, null)
    throw new Error('writer_claim_held')
  }
  const taken = await endOr(pass, runId, async (client, round) => {
    if (accepted) {
      return takeUp(client, round)
    }
    await endUnsent(client, round, 'unavailable')
    return null
  })
  if (taken) {
    const end = await sendRound(pass, taken, stop)
    await finishRound(pass, taken, end)
  }
  return true
}

/** Tells the round's readers why its files can't be sent for now, once for each reason. */
function recordWait(pass: RecordFilesPass, runId: string, reason: string | null) {
  return endOr(pass, runId, async (client, round) => {
    await openRequest(client, round)
    if (await noteWait(client, runId, reason)) {
      await publishManualRun(client, runId)
    }
  })
}

/** Whether this runner may write; rejects when that can't be told for now. */
async function writerAccepted(pass: RecordFilesPass, runId: string) {
  try {
    await requireWriter(pass)
    return true
  } catch (error) {
    if (waitReason(error)) {
      throw error
    }
    log.warn({ event: 'manual_record_files_refused', run_id: runId, error })
    return false
  }
}

/**
 * Decides the round afresh under its lock: ends its request when there is nothing to send, making
 * one if the runner owes it, and otherwise does `owed`. Null when it ended it or it isn't due.
 */
async function endOr<T>(
  { pool, config, fence }: RecordFilesPass,
  runId: string,
  owed: (client: PoolClient, round: RecordFileRound) => Promise<T>,
): Promise<T | null> {
  const decide = (reason: typeof endsUnsent) =>
    transaction(pool, async (client) => {
      await requireProcessFence(client, fence, 'ownership')
      await lockRunDispatchDecision(client, runId)
      const { rows } = await selectNextRecordFileRound(client, config, runId)
      const round = rows[0]
      if (!round) {
        return null
      }
      const end = await reason(client, round)
      if (!end) {
        return owed(client, round)
      }
      await endUnsent(client, round, end)
      return null
    })

  try {
    return await decide(endsUnsent)
  } catch (error) {
    if (waitReason(error) || error instanceof RunnerLockLostError) {
      throw error
    }
    // A round that can't be read would otherwise be tried for ever, before every later one.
    log.error({ event: 'manual_record_files_refused', run_id: runId, error })
    return decide(async () => 'unavailable')
  }
}

/** The round's open request, or a new one of the runner's own. */
async function openRequest(client: PoolClient, round: RecordFileRound) {
  const open = round.request_state === 'queued' || round.request_state === 'sending'
  return open && round.request_id
    ? round.request_id
    : requestFiles(client, round.run_id, null, BigInt(round.dispatch_sequence))
}

/**
 * Ends each request an earlier runner left sending, once `permit` says its child can send nothing
 * more. What it sent is in the files' own journal, and the round asks for the rest again.
 */
export async function interruptLeftFiles(
  pool: Pool,
  config: ManualRunnerConfig,
  permit: (client: PoolClient) => Promise<void>,
) {
  for (const { id, run_id: runId } of (await selectSendingRequests(pool, config)).rows) {
    await transaction(pool, async (client) => {
      await permit(client)
      await lockRunDispatchDecision(client, runId)
      await endRequest(client, id, 'interrupted')
      await publishManualRun(client, runId)
    })
  }
}

async function endUnsent(client: PoolClient, round: RecordFileRound, end: RecordFileEnd) {
  // One cut short, or stopped earlier, says nothing about a dispatch that has ended since.
  const covers = end === 'interrupted' || end === 'stopped' ? undefined : round.dispatch_sequence
  await endRequest(
    client,
    await openRequest(client, round),
    end,
    covers === undefined ? undefined : BigInt(covers),
  )
  await publishManualRun(client, round.run_id)
}

/** Claims the round's request for the child that sends its files. */
async function takeUp(client: PoolClient, round: RecordFileRound): Promise<TakenRound> {
  const requestId = await openRequest(client, round)
  await takeUpRequest(client, requestId, BigInt(round.dispatch_sequence))
  await publishManualRun(client, round.run_id)
  return { round, requestId }
}

/** Why a round's request ends with nothing sent, or null when it has files to send. */
async function endsUnsent(
  client: PoolClient,
  round: RecordFileRound,
): Promise<RecordFileEnd | null> {
  if (round.request_state === 'sending') {
    // Only one child runs at a time and none does now, so its end wasn't recorded.
    return 'interrupted'
  }
  const asked = round.request_state === 'queued'
  if (asked && round.stop_requested) {
    return 'stopped'
  }
  const automatic = !asked || round.request_actor === null
  if (automatic && (await cancellationVersion(client, round.run_id)) !== '0') {
    return 'cancelled'
  }
  const { settled, over } = await filesOf(client, round.run_id)
  if (!settled) {
    return 'not_settled'
  }
  return over ? 'done' : null
}

/** Whether a round is settled, and nothing more can be done for any file it has or owes. */
async function filesOf(client: PoolClient, runId: string) {
  const { plan } = await loadRun(client, runId)
  const states = await supportedStates(client, runId, plan)
  const { settled, files } = await roundFiles(client, runId, plan, states)
  return { settled, over: files.every((file) => file.over) }
}

/** How a round's sending ended; `gave_way` leaves it to be taken up again. */
type SendingEnd = RecordFileEnd | 'gave_way'

async function sendRound(
  { pool, config, stopping, start = startRecordFiles, halt }: RecordFilesPass,
  { round, requestId }: TakenRound,
  stop: AbortSignal,
): Promise<SendingEnd> {
  const runId = round.run_id
  let child: FilesChild
  try {
    const [basis] = await selectPreparationBasis(pool, round.preparation_id)
    const [archive] = await selectPreparationArchive(pool, round.preparation_id)
    if (stop.aborted || stopping()) {
      return 'gave_way'
    }
    const input = {
      databaseUrl: config.applyDatabaseUrl,
      gateRoot: config.gateRoot,
      runId,
      profile: config.profile,
      mediaBlobRoot: config.mediaBlobRoot,
      recordFiles: {
        requestId,
        round: round.round_number,
        approvedAt: round.approved_at.toISOString(),
        basis: basis!.basis_bytes.toString('utf8'),
        archive: archive?.listBytes.toString('utf8') ?? null,
      },
    }
    child = await start(input, halt)
  } catch (error) {
    if (error instanceof Error && error.message === APPLY_NOT_STARTED) {
      return 'gave_way'
    }
    log.error({ event: 'manual_record_files_interrupted', run_id: runId, error })
    return 'interrupted'
  }
  try {
    const ended = await watchToEnd(child, stop, {
      stopWanted: async () =>
        stopping() ||
        (await latestRequest(pool, runId))?.stopRequested === true ||
        (await selectWaitingDispatch(pool, config)).length > 0,
      progress: progressOf(pool, runId),
    })
    if (ended !== 'sent') {
      return ended
    }
    const { over } = await transaction(pool, (client) => filesOf(client, runId))
    return over ? 'done' : 'failed'
  } catch (error) {
    log.error({ event: 'manual_record_files_interrupted', run_id: runId, error })
    return 'interrupted'
  }
}

/** Waits for the child, telling it once to stop when something else needs its turn. */
async function watchToEnd(
  child: FilesChild,
  stop: AbortSignal,
  { stopWanted, progress }: { stopWanted(): Promise<boolean>; progress(): Promise<void> },
) {
  let told = false

  const tell = () => {
    if (!told) {
      told = true
      void child.stop().catch(() => undefined)
    }
  }

  let over = false
  const completed = child.completed.finally(() => {
    over = true
  })
  // Awaited below; a failure before then isn't unhandled.
  completed.catch(() => undefined)
  stop.addEventListener('abort', tell, { once: true })
  if (stop.aborted) {
    tell()
  }

  while (!over) {
    try {
      if (!told && (await stopWanted())) {
        tell()
      }
      await progress()
    } catch (error) {
      // Whether anything waits can't be read, so nothing is held up on the chance that it does.
      log.warn({ event: 'manual_record_files_watch_failed', error })
      tell()
    }
    await Promise.race([completed.catch(() => undefined), sleep(POLL_MS)])
  }
  return (await completed).ended
}

/** Tells the round's readers when more of its files are attached. */
function progressOf(pool: Pool, runId: string) {
  let last: number | null = null
  return async () => {
    const files = latestFiles(await runFiles(pool, runId))
    const attached = files.filter((file) => file.state.reason === null).length
    if (last !== null && attached !== last) {
      await transaction(pool, (client) => publishManualRun(client, runId))
    }
    last = attached
  }
}

async function finishRound(
  { pool, fence }: RecordFilesPass,
  { round, requestId }: TakenRound,
  end: SendingEnd,
) {
  await transaction(pool, async (client) => {
    // Its child is gone, so it may be settled unless another runner has the lock.
    await requireProcessFence(client, fence, 'settlement')
    await lockRunDispatchDecision(client, round.run_id)
    // What was sent is as of this dispatch. A stop may have covered a later one meanwhile.
    const sent = BigInt(round.dispatch_sequence)
    const request = await latestRequest(client, round.run_id)
    if (request?.stopRequested && (end === 'gave_way' || request.dispatchSequence > sent)) {
      await endRequest(client, requestId, 'stopped')
    } else if (end === 'gave_way') {
      await putBackRequest(client, requestId, sent)
    } else {
      await endRequest(client, requestId, end, sent)
    }
    await publishManualRun(client, round.run_id)
  })
}
