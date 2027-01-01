import type { Pool, PoolClient } from 'pg'
import { strictJson } from '@invimport/contracts/json'
import { heldLineOf } from '#/inventory/order-replies.ts'
import type { EffectsPlan } from './effects-plan.ts'
import type { OrderFacts } from './order-recovery.ts'
import { isLineReceived, isOrderAction, isReceivedLot } from './order-steps.ts'
import { classifyScan, scanSpecification } from './stock-scan.ts'
import { selectRunReceipts } from './supported-assessments.repository.ts'
import { selectRunIntents } from './supported-journal.repository.ts'

type Intent = Awaited<ReturnType<typeof selectRunIntents>>[number]

const RESENDS: ReadonlySet<string | null> = new Set(['resend_receive', 'resend_order_action'])

/** The recovery facts of each line create, issue, completion and receive of the plan's order. */
export async function orderFactsFor(client: Pool | PoolClient, runId: string, plan: EffectsPlan) {
  const facts = new Map<string, OrderFacts>()
  if (!plan.purchaseOrder) {
    return facts
  }
  const intents = await selectRunIntents(client, runId)
  const receipts = await selectRunReceipts(client, runId)
  const steps = [
    ...plan.effects.filter(({ kind }) => isOrderAction(kind) || kind === 'create_order_line'),
    ...plan.operations.filter(({ operationKey }) => isReceivedLot(plan, operationKey)),
  ]
  for (const step of steps) {
    const own = intents.filter((row) => row.operationKey === step.operationKey)
    const sent = own.filter((row) => row.kind === 'create' && row.certainty !== 'none')
    const latest = sent.at(-1)
    const since = own.filter(
      (row) => row.kind === 'verify' && row.sequence > (latest?.sequence ?? 0),
    )
    const receipt = receipts.filter((row) => row.operationKey === step.operationKey).at(-1)
    const unmoved =
      receipt?.outcome === 'missing_or_changed' && receipt.sequence > (latest?.sequence ?? 0)
        ? receipt.intentId
        : null
    facts.set(step.operationKey, {
      sentAt: latest?.createdAt ?? null,
      resent: sent.some((row) => RESENDS.has(row.recoveryKind)),
      refused: sent.length > 0 && sent.every((row) => row.status === 400),
      unchangedBy: latest ? ('kind' in step ? unmoved : foundNothing(since)) : null,
    })
  }
  return facts
}

/** The read of its line that ended a receive's latest check, when neither it nor the scan found any. */
function foundNothing(checks: readonly Intent[]) {
  const [scan, line] = checks.slice(-2)
  const key = scan && scanSpecification(scan.requestBytes)
  if (!key || !line?.responseBytes || line.status !== 200) {
    return null
  }
  const { pk, order } = strictJson(line.requestBytes.toString('utf8')) as Record<string, unknown>
  if (typeof pk !== 'string' || typeof order !== 'string') {
    return null
  }
  const held = heldLineOf(line.responseBytes, { pk, order })
  const unowned = classifyScan(scan.status, scan.responseBytes, key.barcode).kind === 'unowned'
  return unowned && held && !isLineReceived(held) ? line.id : null
}
