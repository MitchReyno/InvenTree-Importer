import { isEffectsPlan, type EffectsPlan } from './effects-plan.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { SupportedRecoveryKind } from '#/execution/schema.ts'
import { lockRun, snapshot } from '#/execution/authority.service.ts'
import { supportedStates } from './effects-state.service.ts'
import { resumable } from './state-rules.ts'
import { linkChoicesOffered, linkRecovery, onlyLinkChoices } from './link-recovery.ts'
import { requireEarlierWriteOpen } from '#/execution/cutover-policy.service.ts'
import { claimGuardForRun } from '#/execution/guards.repository.ts'
import { selectOtherSourceRuns } from '#/execution/runs.repository.ts'
import {
  insertSupportedRecovery,
  selectSupportedRecoveryKinds,
} from './supported-recoveries.repository.ts'

export async function selectSupportedRecovery(
  client: PoolClient,
  runId: string,
  key: string,
  actorId: string,
  kind: SupportedRecoveryKind,
) {
  const authority = await lockRun(client, runId)
  if (authority.actorId !== actorId || !isEffectsPlan(authority.plan)) {
    throw new Error('recovery_scope_mismatch')
  }
  if (kind !== 'verify_effect') {
    await requireEarlierWriteOpen(client, authority.plan)
  }
  const states = await supportedStates(client, runId, authority.plan)
  const state = states.find((item) => item.operationKey === key)
  if (!state) {
    throw new Error('recovery_scope_mismatch')
  }
  if (state.conflict) {
    throw new Error('effect_conflict_recorded')
  }
  if (kind === 'resend_link' || kind === 'settle_without_link') {
    if (linkRecovery(state, states) !== kind) {
      throw new Error(kind === 'resend_link' ? 'link_not_resendable' : 'link_not_settleable')
    }
  } else if (kind === 'verify_effect') {
    if (!state.createIntentId || state.remotePks.length !== 1 || state.certainty === 'none') {
      throw new Error('unattributed_effect_not_verifiable')
    }
  } else if (!resumable(state) || (await snapshot(client, runId)).state === 'recovery_required') {
    throw new Error('effect_create_not_recoverable')
  }
  const prior = await selectOtherSourceRuns(client, authority, runId)
  for (const row of prior) {
    const state = await snapshot(client, row.id)
    if (state.state === 'recovery_required' || state.state === 'queued') {
      throw new Error('source_history_unsettled')
    }
  }
  const version = await cancellationVersion(client, runId)
  const id = randomUUID()
  await insertSupportedRecovery(client, id, runId, key, actorId, version, kind)
  await claimGuardForRun(client, runId, authority)
  return id
}

export async function supportedVerificationOnly(client: PoolClient, runId: string, ids: string[]) {
  if (!ids.length) {
    return false
  }
  const selected = await selectSupportedRecoveryKinds(client, runId, ids)
  return selected.length === ids.length && selected.every((row) => row.kind === 'verify_effect')
}

/**
 * Whether a dispatch asks only for its run's links to be resent or settled, and whether the run
 * still offers that. Anything `other` is known from its kinds alone, with no state read.
 */
export type LinkSelection = 'offered' | 'withdrawn' | 'other'

export async function selectedLinks(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  ids: string[],
): Promise<LinkSelection> {
  const selected = ids.length ? await selectSupportedRecoveryKinds(client, runId, ids) : []
  if (selected.length !== ids.length || !onlyLinkChoices(selected)) {
    return 'other'
  }
  const states = await supportedStates(client, runId, plan)
  return linkChoicesOffered(selected, states) ? 'offered' : 'withdrawn'
}
