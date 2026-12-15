import type { Pool, PoolClient } from 'pg'

import type { EffectsPlan } from './effects-plan.ts'
import type { LinkFacts } from './link-recovery.ts'
import { itemBarcodeHash, itemReadSpecification, keyHash } from './stock-scan.ts'
import { selectLinkReceipts } from './supported-assessments.repository.ts'
import { selectLinkIntents } from './supported-journal.repository.ts'

/**
 * Each `/4` link's recovery facts, read from its journal in `sequence` order (design D4, "Link
 * recovery"). A link intent counts as sent unless its result proved it never left.
 */
export async function linkFactsFor(client: Pool | PoolClient, runId: string, plan: EffectsPlan) {
  const facts = new Map<string, LinkFacts>()
  const links = plan.effects.filter((effect) => effect.kind === 'link_stock_barcode')
  if (!links.length) {
    return facts
  }
  const intents = await selectLinkIntents(client, runId)
  const receipts = await selectLinkReceipts(client, runId)
  for (const link of links) {
    const own = intents.filter((row) => row.operationKey === link.operationKey)
    const sent = own.filter((row) => row.kind === 'create' && row.certainty !== 'none')
    const latestLink = sent.at(-1)?.sequence ?? null
    // Only a read with a retained reply can have stopped a resend.
    const latestRead = own
      .filter((row) => row.kind === 'read' && row.status !== null && itemRead(row))
      .at(-1)
    const receipt = receipts.filter((row) => row.operationKey === link.operationKey).at(-1)
    facts.set(link.operationKey, {
      resent: sent.some((row) => row.recoveryKind === 'resend_link'),
      latestLink,
      resendBlocked:
        latestRead &&
        latestRead.sequence > (latestLink ?? 0) &&
        stopsResend(latestRead, String(link.input.barcode))
          ? latestRead.sequence
          : null,
      stockKey: link.dependencies[0],
      receipt: receipt
        ? { sequence: receipt.sequence, intentId: receipt.intentId, outcome: receipt.outcome }
        : null,
    })
  }
  return facts
}

function itemRead(row: { requestBytes: Buffer }) {
  return itemReadSpecification(row.requestBytes) !== null
}

/** An item read that shows another barcode, or proves nothing about the item's barcode. */
function stopsResend(
  row: { requestBytes: Buffer; status: number | null; responseBytes: Buffer | null },
  barcode: string,
) {
  const spec = itemReadSpecification(row.requestBytes)
  const hash = spec ? itemBarcodeHash(row.status, row.responseBytes, spec.pk) : null
  return hash === null || (hash !== '' && hash !== keyHash(barcode))
}
