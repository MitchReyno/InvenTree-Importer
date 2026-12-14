import type { PoolClient } from 'pg'
import type { HeaderWorkDto } from '@invimport/contracts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { importHeaderRuns } from '#/review/reads.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'

export async function importHeaderWork(client: PoolClient, config: ManualConfig, batchId?: string) {
  const work: HeaderWorkDto['work'] = []
  const runs = await importHeaderRuns(client, config, batchId)
  for (const row of runs.slice(0, 100)) {
    const run = await manualRunSnapshot(client, config, row.id)
    if (run.state === 'settled_complete' && row.batchId !== batchId) {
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
  return { work, truncated: runs.length > 100 }
}
