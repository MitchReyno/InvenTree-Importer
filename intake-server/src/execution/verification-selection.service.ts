import type { PoolClient } from 'pg'
import { attachmentVerificationOnly } from './attachments/attachment-recovery.service.ts'
import { isEffectsPlan } from './effects/effects-plan.ts'
import { supportedVerificationOnly } from './effects/effects-recovery.service.ts'
import type { ExecutablePlan } from './media-plan.ts'

/** Whether a dispatch's selected recoveries only verify this run's effects or only its attachments. */
export async function verificationOnlySelection(
  client: PoolClient,
  runId: string,
  plan: ExecutablePlan,
  recoveryIds: string[],
) {
  if (plan.version !== 'bench-stock-plan/1') {
    if (await attachmentVerificationOnly(client, runId, recoveryIds)) {
      return true
    }
  }
  return isEffectsPlan(plan) && (await supportedVerificationOnly(client, runId, recoveryIds))
}
