import type { Pool, PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import { failureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { requireDesignatedWriter } from '#/execution/designation.service.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { roundFiles } from '#/execution/record-files/due-files.service.ts'
import {
  endRequest,
  latestRequest,
  putBackRequest,
  requestFiles,
  takeUpRequest,
} from '#/execution/record-files/record-file-requests.service.ts'
import { latestFiles, runFiles } from '#/execution/record-files/record-files.service.ts'
import type { RecordFilesResult } from '#/execution/record-files/record-files-apply.service.ts'
import type { RecordFileEnd } from '#/execution/schema.ts'
import { startRecordFiles } from '#/execution/supervisor.ts'
import { lockRunDispatchDecision, selectWaitingDispatch } from '#/review/dispatches.repository.ts'
import { publishManualRun } from '#/review/events.service.ts'
import { selectPreparationBasis } from '#/review/preparation/preparations.repository.ts'
import {
  selectNextRecordFileRound,
  type RecordFileRound,
} from '#/review/record-file-rounds.repository.ts'
import { sleep } from '#/time/clock.ts'
import { waitReason } from './dispatch-wait.ts'
import type { RunnerLifecycle } from './runner-lifecycle.ts'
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
  start?: (input: Parameters<typeof startRecordFiles>[0]) => Promise<FilesChild>
}

/**
 * Starts one pass in the background whenever the turn is free, so the runner's loop never waits for
 * files. A verify-only runner never writes, so it sends none.
 */
export function recordFilesPasses(
  turns: WriterTurns,
  lifecycle: Pick<RunnerLifecycle, 'track'>,
  pass: RecordFilesPass,
) {
  const passes = failureRun({
    failed: 'manual_record_files_pass_failed',
    recovered: 'manual_record_files_pass_recovered',
  })

  return () => {
    const started =
      pass.config.verifyOnly || pass.stopping()
        ? null
        : turns.files((stop) => sendNextRecordFiles(pass, stop))
    if (started) {
      void lifecycle.track(() =>
        started.then(
          () => passes.succeeded(),
          (error: unknown) => passes.failed({ error }),
        ),
      )
    }
  }
}

interface TakenRound {
  round: RecordFileRound
  requestId: string
}

/**
 * Takes up the next round whose files are due and sends them, or ends its request when there is
 * nothing to send. It runs outside any dispatch, so nothing waits for it: a queued dispatch, the
 * operator's stop and the runner's own each end the child after the request it has out. Returns
 * whether it took one up.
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
  const taken = await takeRound(pool, config, rows[0].run_id)
  if (taken) {
    const end = await sendRound(pass, taken, stop)
    await finishRound(pool, taken, end)
  }
  return true
}

/** Claims the round's request, making it if the runner owes one, or ends it without a child. */
async function takeRound(
  pool: Pool,
  config: ManualRunnerConfig,
  runId: string,
): Promise<TakenRound | null> {
  const take = (decide: typeof endsUnsent) =>
    transaction(pool, async (client) => {
      await lockRunDispatchDecision(client, runId)
      const { rows } = await selectNextRecordFileRound(client, config, runId)
      const round = rows[0]
      if (!round) {
        return null
      }
      const sequence = BigInt(round.dispatch_sequence)
      const open = round.request_state === 'queued' || round.request_state === 'sending'
      const end = await decide(client, round)
      const requestId =
        open && round.request_id
          ? round.request_id
          : await requestFiles(client, runId, null, sequence)
      if (end) {
        // One cut short says nothing about a dispatch that has ended since.
        await endRequest(client, requestId, end, end === 'interrupted' ? undefined : sequence)
      } else {
        await takeUpRequest(client, requestId, sequence)
      }
      await publishManualRun(client, runId)
      return end ? null : { round, requestId }
    })

  try {
    return await take(endsUnsent)
  } catch (error) {
    if (waitReason(error)) {
      throw error
    }
    // A round that can't be read would otherwise be tried for ever, before every later one.
    log.error({ event: 'manual_record_files_refused', run_id: runId, error })
    return take(async () => 'unavailable')
  }
}

/** Why a round's request ends with nothing sent, or null when it has files to send. */
async function endsUnsent(
  client: PoolClient,
  round: RecordFileRound,
): Promise<RecordFileEnd | null> {
  if (round.request_state === 'sending') {
    // Only one child runs at a time and none does now, so its runner ended without it.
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
  const { plan } = await loadRun(client, round.run_id)
  if (!isEffectsPlan(plan)) {
    return 'done'
  }
  const states = await supportedStates(client, round.run_id, plan)
  const { settled, files } = await roundFiles(client, round.run_id, plan, states)
  if (!settled) {
    return 'not_settled'
  }
  return files.every((file) => file.over) ? 'done' : null
}

/** How a round's sending ended; `gave_way` leaves it to be taken up again. */
type SendingEnd = RecordFileEnd | 'gave_way'

async function sendRound(
  { pool, config, stopping, checkWriter, start = startRecordFiles }: RecordFilesPass,
  { round, requestId }: TakenRound,
  stop: AbortSignal,
): Promise<SendingEnd> {
  const runId = round.run_id
  let child: FilesChild
  try {
    await (checkWriter?.() ?? requireDesignatedWriter(pool, config.deploymentId, config.profile))
  } catch (error) {
    log.warn({ event: 'manual_record_files_refused', run_id: runId, error })
    return 'unavailable'
  }
  try {
    const [basis] = await selectPreparationBasis(pool, round.preparation_id)
    child = await start({
      databaseUrl: config.applyDatabaseUrl,
      gateRoot: config.gateRoot,
      runId,
      profile: config.profile,
      recordFiles: {
        requestId,
        round: round.round_number,
        approvedAt: round.approved_at.toISOString(),
        basis: basis!.basis_bytes.toString('utf8'),
      },
    })
  } catch (error) {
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
    const files = latestFiles(await runFiles(pool, runId))
    return files.every((file) => file.state.over) ? 'done' : 'failed'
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

async function finishRound(pool: Pool, { round, requestId }: TakenRound, end: SendingEnd) {
  await transaction(pool, async (client) => {
    await lockRunDispatchDecision(client, round.run_id)
    if (end !== 'gave_way') {
      await endRequest(client, requestId, end)
    } else if ((await latestRequest(client, round.run_id))?.stopRequested) {
      await endRequest(client, requestId, 'stopped')
    } else {
      await putBackRequest(client, requestId, BigInt(round.dispatch_sequence))
    }
    await publishManualRun(client, round.run_id)
  })
}
