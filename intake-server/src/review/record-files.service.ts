import type { Pool, PoolClient } from 'pg'
import type { ManualRunDto } from '@invimport/contracts'
import { fail } from '#/capture/model.ts'
import { idempotent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import {
  continueFiles,
  latestRequest,
  requestFiles,
  stopFiles,
} from '#/execution/record-files/record-file-requests.service.ts'
import type { ManualConfig } from './authority.service.ts'
import { lockRunDispatchDecision, selectLatestDispatchState } from './dispatches.repository.ts'
import { publishManualRun } from './events.service.ts'
import { manualRunSnapshot } from './runs.service.ts'

type RecordFiles = NonNullable<ManualRunDto['record_files']>

export interface RecordFilesCommand {
  runId: string
  key: string
  input: { expected_run_revision: string }
}

/**
 * Asks the runner for every file of a round that isn't attached. It never changes the round's
 * effects, so a complete, incomplete or cancelled round takes it. While the files are already being
 * sent it asks for nothing more, and takes back a stop.
 */
export async function attachRecordFiles(
  pool: Pool,
  config: ManualConfig,
  command: RecordFilesCommand,
  /** Refuses unless the operator's access was just checked. It asks InvenTree, so it runs first. */
  requireFreshAccess?: () => Promise<void>,
) {
  if (requireFreshAccess) {
    if (!config.deploymentId) {
      fail('run_writes_unavailable', 409)
    }
    await requireFreshAccess()
  }
  return recordFilesCommand(pool, config, 'attach_record_files', command, async (client, files) => {
    const { runId } = command
    if (files.state === 'stopping') {
      return () => continueFiles(client, runId, config.actorId)
    }
    const queued = files.state === 'queued'
    const request = queued ? await latestRequest(client, runId) : null
    if (files.state === 'sending' || (request && request.state !== 'ended')) {
      return null
    }
    // Queued with no open request: the runner would ask itself, but not for a cancelled round.
    if (!queued && !files.can_attach) {
      fail('record_files_not_offered', 409)
    }
    const [latest] = await selectLatestDispatchState(client, runId)
    return () => requestFiles(client, runId, config.actorId, latest!.sequence)
  })
}

/** Asks the runner to stop sending a round's files; the rest wait to be asked for again. */
export function stopRecordFiles(pool: Pool, config: ManualConfig, command: RecordFilesCommand) {
  const { runId } = command
  return recordFilesCommand(pool, config, 'stop_record_files', command, async (client, files) => {
    if (!files.can_stop) {
      return null
    }
    const request = await latestRequest(client, runId)
    const [latest] = await selectLatestDispatchState(client, runId)
    return async () => {
      // The runner may not have asked for them yet, so there is a request for it to end.
      if (!request || request.state === 'ended') {
        await requestFiles(client, runId, config.actorId, latest!.sequence)
      }
      await stopFiles(client, runId, latest!.sequence)
    }
  })
}

function recordFilesCommand(
  pool: Pool,
  config: ManualConfig,
  action: 'attach_record_files' | 'stop_record_files',
  { runId, key, input }: RecordFilesCommand,
  /** The change to make, or null when there is nothing to change. */
  decide: (client: PoolClient, files: RecordFiles) => Promise<(() => Promise<unknown>) | null>,
) {
  return transaction(pool, (client) =>
    idempotent(
      client,
      {
        actorId: config.actorId,
        action: `manual_${action}`,
        resourceKey: `${config.targetId}:${config.targetContextId}:${runId}`,
        key,
      },
      input,
      async () => {
        // The runner takes up and ends a request under this lock too.
        await lockRunDispatchDecision(client, runId)
        const run = await manualRunSnapshot(client, config, runId)
        if (!run.record_files) {
          fail('record_files_not_offered', 409)
        }
        const change = await decide(client, run.record_files)
        if (change) {
          if (run.revision !== input.expected_run_revision) {
            fail('revision_conflict', 412)
          }
          await change()
          await publishManualRun(client, runId)
        }
        return {
          run_id: runId,
          approval_id: run.approval_id,
          preparation_id: run.preparation_id,
        }
      },
    ),
  )
}
