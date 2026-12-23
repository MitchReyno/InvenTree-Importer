import {
  checkpointSupportedRequest,
  type SupportedJournalContext,
} from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import { selectLatestSend, selectOpenSends } from './supported-journal.repository.ts'

/** The latest send with a recorded outcome, which a read-back's receipt names. */
export async function latestSend(context: SupportedJournalContext, step: EffectOperation) {
  const rows = await selectLatestSend(context.pool, context.runId, step)
  return rows[0]?.id ?? null
}

/**
 * A link or tags update left without a result by a crash may have been sent. It can only change
 * the item it names, so under a later recovery it is recorded as lost and attributed to that item.
 */
export async function closeInterruptedSends(
  context: SupportedJournalContext,
  step: EffectOperation,
  pk: string,
) {
  const open = await selectOpenSends(context.pool, context.runId, step)
  for (const row of open) {
    await checkpointSupportedRequest(context, step, 'create', row.id, 'transport_loss', null, {
      pks: [pk],
      confirmed: false,
    })
  }
}
