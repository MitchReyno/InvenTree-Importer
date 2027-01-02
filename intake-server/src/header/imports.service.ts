import type { PoolClient } from 'pg'
import { roundNeed, type HeaderWorkDto } from '@invimport/contracts'
import { claimsReader } from '#/execution/claims.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { importHeaderRuns } from '#/review/reads.service.ts'
import { unreadableBatches, type UnreadableBatches } from '#/processing/unreadable-batches.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'

/** Runs listed as import work; one more is read to tell whether the list is truncated. */
const IMPORT_RUNS = 100

export async function importHeaderWork(
  client: PoolClient,
  config: ManualConfig,
  batchId?: string,
  unreadable: UnreadableBatches = unreadableBatches(),
) {
  const work: HeaderWorkDto['work'] = []
  const runs = await importHeaderRuns(client, config, IMPORT_RUNS + 1, batchId)
  let truncated = runs.length > IMPORT_RUNS
  const claims = claimsReader(client)
  for (const row of runs.slice(0, IMPORT_RUNS)) {
    const run = await unreadable.readable(row.batchId, `import ${row.id}`, () =>
      manualRunSnapshot(client, config, row.id, claims),
    )
    if (!run) {
      truncated = true
      continue
    }
    const need = roundNeed(run)
    if (run.state === 'settled_complete' && !need && row.batchId !== batchId) {
      continue
    }
    if (run.state === 'settled_incomplete' && !need) {
      continue
    }
    // `effect_certainty` is of stock creates alone. Inventory is done once every step is.
    const isWaiting = run.supported_effects?.some(({ certainty }) => certainty !== 'confirmed')
    const isShort = run.effect_certainty === 'confirmed' && (need !== null || isWaiting)
    work.push({
      kind: 'import',
      id: run.run_id,
      batch_id: run.batch_id,
      stage: 'inventory',
      state: run.state,
      ...(need ? { round_need: need } : {}),
      steps: [
        { name: 'approval', state: 'confirmed' },
        { name: 'dispatch', state: run.dispatch_state },
        { name: 'inventory', state: isShort ? 'mixed' : run.effect_certainty },
      ],
      steps_complete: false,
    })
  }
  return { work, truncated }
}
