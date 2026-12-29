import { attachRecordFiles, stopRecordFiles } from '#/review/record-files.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'
import { sendNextRecordFiles } from '#/review/runner/record-files-pass.service.ts'
import { RUN } from './fake-executor.ts'
import { recordFilesRound } from './record-files-round.ts'

/** What a command on the round's files answers. */
export const ACCEPTED = {
  run_id: RUN.runId,
  approval_id: RUN.approvalId,
  preparation_id: RUN.preparationId,
}

/** A round whose files InvenTree refused, so that they can be asked for again. */
export async function refusedFiles() {
  const round = await recordFilesRound()
  round.faults.instead = ([method]) =>
    method === 'sendRecordFile' ? { status: 400, body: {} } : undefined
  await sendNextRecordFiles(round.pass, new AbortController().signal)
  const read = () => manualRunSnapshot(round.client, round.config, RUN.runId)
  const command = async (key: string, revision?: string) => ({
    runId: RUN.runId,
    key,
    input: { expected_run_revision: revision ?? (await read()).revision },
  })
  return {
    ...round,
    read,
    command,
    attach: async (key = 'key', revision?: string, access?: () => Promise<void>) =>
      attachRecordFiles(round.pool, round.config, await command(key, revision), access),
    stop: async (key = 'stop', revision?: string) =>
      stopRecordFiles(round.pool, round.config, await command(key, revision)),
  }
}
