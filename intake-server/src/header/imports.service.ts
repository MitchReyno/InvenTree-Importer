import type { PoolClient } from 'pg'
import { needsSomebody, type HeaderWorkDto } from '@invimport/contracts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { importHeaderRuns } from '#/review/reads.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'

/** Runs listed as import work; one more is read to tell whether the list is truncated. */
const IMPORT_RUNS = 100

export async function importHeaderWork(client: PoolClient, config: ManualConfig, batchId?: string) {
  const work: HeaderWorkDto['work'] = []
  const runs = await importHeaderRuns(client, config, IMPORT_RUNS + 1, batchId)
  for (const row of runs.slice(0, IMPORT_RUNS)) {
    const run = await manualRunSnapshot(client, config, row.id)
    if (run.state === 'settled_complete' && row.batchId !== batchId) {
      continue
    }
    // Later rounds took up all it fell short in, so they are the work.
    if (run.state === 'settled_incomplete' && !needsSomebody(run)) {
      continue
    }
    work.push({
      kind: 'import',
      id: run.run_id,
      batch_id: run.batch_id,
      stage: 'inventory',
      state: run.state,
      steps: [
        { name: 'approval', state: 'confirmed' },
        { name: 'dispatch', state: run.dispatch_state },
        { name: 'inventory', state: run.effect_certainty },
      ],
      steps_complete: false,
    })
  }
  return { work, truncated: runs.length > IMPORT_RUNS }
}
