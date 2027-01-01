import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { saidNotMade, type ClaimsReader } from '#/execution/claims.service.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'
import { stockHeldBefore } from './answer-facts.service.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { isEffectsPlan, type EffectsStockOperation } from './effects-plan.ts'
import { selectRuledOutStock } from './lost-creates.repository.ts'
import { isReceivedLot } from './order-steps.ts'
import { readMatchingStock, stockReader, type LostStock } from './matching-stock.service.ts'
import { selectSentCreateIntent } from './supported-journal.repository.ts'

/**
 * The most stock created since an earlier send that is looked through. With more, the line isn't
 * sent: an item of that send could be among the rest.
 */
const MOST_STOCK = 1000

/** What each earlier run of this lot sent that the operator said made nothing. */
async function earlierSends(
  { pool, plan, runId }: SupportedJournalContext,
  { contributionKey }: Pick<EffectsStockOperation, 'contributionKey'>,
  claims: ClaimsReader,
): Promise<LostStock[]> {
  const chain = await claims.lotOfOthers(plan.targetId, contributionKey, runId)
  const sends: LostStock[] = []
  for (const claim of chain ? saidNotMade(chain) : []) {
    if (claim.runId === runId || !isEffectsPlan(claim.plan)) {
      continue
    }
    // A receive's item carries the lot's key, so the scan before the create has looked for it.
    if (isReceivedLot(claim.plan, claim.operationKey)) {
      continue
    }
    const [sent] = (await selectSentCreateIntent(pool, claim.state!, claim.runId)).rows
    if (!sent) {
      throw new Error('verification_binding_unavailable')
    }
    const answers = await selectRuledOutStock(pool, claim.runId, claim.operationKey)
    sends.push({
      version: claim.plan.version,
      request: sent.request_bytes,
      sentAt: sent.created_at,
      heldBefore: await stockHeldBefore(pool, claim.runId),
      ruledOut: new Set(answers.flatMap((answer) => answer.ruledOutPks ?? [])),
    })
  }
  return sends
}

/**
 * Looks for the item of each earlier round of this lot that the operator said made nothing, just
 * before the lot's stock is created again. InvenTree takes a second identical item, and the earlier
 * one can have landed after the answer. One found settles the line unsent, and a failed look sends
 * nothing and leaves the line to be resumed. The answer is final, so one `claims` serves every line.
 */
export async function earlierStockAbsent(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: ReturnType<typeof inventoryTransport>,
  step: EffectsStockOperation,
  recovery: SupportedRecovery | undefined,
  claims: ClaimsReader,
): Promise<'create' | 'conflict' | 'stop'> {
  const sends = await earlierSends(context, step, claims)
  const read = stockReader(deps, context, step, recovery)
  for (const lost of sends) {
    const found = await readMatchingStock(read, context, transport, step, lost, {
      most: MOST_STOCK,
      whole: true,
    })
    if (!found) {
      return 'stop'
    }
    const [item] = found
    if (item) {
      const { pool, runId } = context
      const key = step.operationKey
      await recordSupportedConflict(pool, runId, key, item.intentId, 'earlier_stock_found')
      return 'conflict'
    }
  }
  return 'create'
}
