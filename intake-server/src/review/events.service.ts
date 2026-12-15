import type { PoolClient } from 'pg'

import { appendEvent } from '#/db/authority.ts'

import { selectRunStream } from './runs.repository.ts'

/** Stream lock is acquired last, after the original dispatch/command decision. */
export async function publishManualRun(client: PoolClient, runId: string) {
  const result = await selectRunStream(client, runId)
  const run = result.rows[0]
  if (!run) {
    throw new Error('manual_run_missing')
  }
  await appendEvent(client, run.stream_id, 'manual_run_changed', {
    batch_id: run.batch_id,
    run_id: runId,
  })
}
