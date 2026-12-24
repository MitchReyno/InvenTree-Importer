import type { Pool, PoolClient } from 'pg'
import type { EffectsPlan } from './effects-plan.ts'
import { selectRunReceipts } from './supported-assessments.repository.ts'
import { selectRunIntents } from './supported-journal.repository.ts'
import type { TagsFacts } from './tags-recovery.ts'

/**
 * Each tags step's recovery facts, read from its journal in `sequence` order. An update counts as
 * sent unless its result proved it never left.
 */
export async function tagsFactsFor(client: Pool | PoolClient, runId: string, plan: EffectsPlan) {
  const facts = new Map<string, TagsFacts>()
  const steps = plan.effects.filter((effect) => effect.kind === 'stock_tags')
  if (!steps.length) {
    return facts
  }
  const intents = await selectRunIntents(client, runId)
  const receipts = await selectRunReceipts(client, runId)
  for (const step of steps) {
    const sent = intents.filter(
      (row) =>
        row.operationKey === step.operationKey && row.kind === 'create' && row.certainty !== 'none',
    )
    const receipt = receipts.filter((row) => row.operationKey === step.operationKey).at(-1)
    facts.set(step.operationKey, {
      latestSend: sent.at(-1)?.sequence ?? null,
      receipt: receipt ? { sequence: receipt.sequence, outcome: receipt.outcome } : null,
      dependencies: step.dependencies,
    })
  }
  return facts
}
