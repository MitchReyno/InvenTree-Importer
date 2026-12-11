import { executorGuards, executorAttachmentRecoveries } from '#/execution/schema.ts'
import { and, eq, inArray } from 'drizzle-orm'
import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.ts'
import { applyAttachments } from '#/execution/attachments/attachment-apply.ts'
import { attachmentRecoveryColumns } from '#/execution/attachments/attachment-recovery.ts'
import { lockRun, snapshot } from '#/execution/authority.ts'
import { supportedCreateBody } from './effects-body.ts'
import { sentCreateBody } from './effects-sent-body.ts'
import { reusedRecordsUsable } from './effects-index.ts'
import { companyMultipart } from '#/execution/company-wire.ts'
import { fieldsMatch, replyRules } from './effects-evidence.ts'
import {
  recordSupportedAssessment,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.ts'
import { cataloguePreconditionsComplete } from './effects-preconditions.ts'
import { performSupportedRequest } from './effects-request.ts'
import { catalogueEffects, FOURTH_EFFECTS_VERSION, type EffectsPlan } from './effects-plan.ts'
import { isFourthEffectKind } from './fourth-effects-scope.ts'
import { applyStockLink, scanBeforeCreate } from './stock-attribution.ts'
import { applyStockAttachmentEffect } from '#/execution/attachments/stock-attachment-apply.ts'
import { supportedStates, type SupportedState } from './effects-state.ts'
import type { EffectStep } from './effects-step.ts'
import { effectStepKey, effectStepKind } from './effects-step.ts'
import { applyPartAttachmentEffect } from '#/execution/attachments/part-attachment-apply.ts'
import { applyStageEffect, isStageStep } from './stage-effects-apply.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import { supportedRecoveries } from '#/execution/schema.ts'
import { executorTransaction } from '#/execution/transaction.ts'

export { attributedPks, supportedResponseEvidence } from './effects-evidence.ts'

export async function applySupportedEffects(
  deps: ApplyDependencies,
  runId: string,
  plan: EffectsPlan,
  recoveryIds: readonly string[],
  health: () => Promise<void>,
  transport: ReturnType<typeof inventoryTransport> = inventoryTransport(deps.profile),
) {
  if (deps.profile.effectsCapability !== plan.capability) {
    throw new Error('effects_apply_capability_unavailable')
  }
  const selected = await selectedRecoveries(deps, recoveryIds)
  const attachmentRecoveries = await executeDatabaseQuery(
    queryDatabase(deps.pool)
      .select(attachmentRecoveryColumns)
      .from(executorAttachmentRecoveries)
      .where(inArray(executorAttachmentRecoveries.id, recoveryIds)),
  )
  const selectedRunIds = [
    ...selected.map((row) => row.runId),
    ...attachmentRecoveries.map((row) => row.run_id),
  ]
  if (
    selectedRunIds.length !== recoveryIds.length ||
    selectedRunIds.some((selectedRunId) => selectedRunId !== runId)
  ) {
    throw new Error('recovery_scope_mismatch')
  }
  const context: SupportedJournalContext = { pool: deps.pool, runId, plan, health }
  for (const step of orderedSteps(plan)) {
    const recovery = selected.find((row) => row.operationKey === effectStepKey(step))
    if (recoveryIds.length && !recovery) {
      continue
    }
    const states = await supportedStates(deps.pool, runId, plan)
    const current = states.find((state) => state.operationKey === effectStepKey(step))!
    if ('kind' in step && isStageStep(step)) {
      const next = await applyStageEffect(deps, context, transport, step, recovery, current, states)
      if (next === 'stop') {
        break
      }
      continue
    }
    if ('kind' in step && isFourthEffectKind(step.kind)) {
      const apply = step.kind === 'link_stock_barcode' ? applyStockLink : applyStockAttachmentEffect
      const next = await apply(deps, context, transport, step, recovery, current, states)
      if (next === 'stop') {
        break
      }
      continue
    }
    // A verification checks the record against the create that made it, whatever has changed since.
    const body =
      recovery?.kind === 'verify_effect'
        ? await sentCreateBody(deps.pool, runId, plan, step, current)
        : await supportedCreateBody(deps.pool, runId, plan, step)
    if (!body) {
      continue
    }
    const kind = effectStepKind(step)
    if (kind === 'part_attachment' && 'kind' in step) {
      const next = await applyPartAttachmentEffect(
        deps,
        context,
        transport,
        step,
        body,
        recovery,
        current,
        states,
      )
      if (next === 'stop') {
        break
      }
      continue
    }
    if (recovery?.kind === 'verify_effect') {
      await inspectKnownEffect(deps, context, transport, step, body, recovery, current, kind)
      continue
    }
    if (current.certainty === 'confirmed' || current.conflict) {
      continue
    }
    if (current.certainty === 'unknown' || states.some((state) => state.certainty === 'unknown')) {
      break
    }
    // New stock waits while its new location or any reused record has failed an inspection.
    if (!('kind' in step) && !(await stockWritable(deps.pool, plan, step, states))) {
      continue
    }
    const complete = await cataloguePreconditionsComplete(
      deps,
      context,
      transport,
      step,
      body,
      recovery,
    )
    if (!complete) {
      break
    }
    const logo =
      'kind' in step && step.kind === 'create_company'
        ? plan.companies!.find((item) => item.draftId === step.partSubjectId)!.spec.logo
        : null
    if (logo) {
      if (!deps.mediaStore) {
        throw new Error('media_storage_unavailable')
      }
      const { image: _image, ...fields } = body as Record<string, string | boolean>
      const multipart = companyMultipart(
        step.operationKey,
        fields,
        logo,
        await deps.mediaStore.read(logo.blobDigest),
      )
      await performSupportedRequest(
        deps,
        context,
        step,
        'create',
        {
          kind,
          body,
          versionId: logo.versionId,
          blobDigest: logo.blobDigest,
          multipartDigest: multipart.digest,
          contentType: multipart.contentType,
        },
        () => transport.sendCompanyWithImage(plan, multipart.body, multipart.contentType),
        recovery,
      )
      continue
    }
    if (plan.version === FOURTH_EFFECTS_VERSION && !('kind' in step)) {
      const scanned = await scanBeforeCreate(deps, context, transport, step, recovery)
      if (scanned === 'stop') {
        break
      }
      if (scanned === 'skip') {
        continue
      }
    }
    await performSupportedRequest(
      deps,
      context,
      step,
      'create',
      { kind, body },
      () => transport.sendSupported(plan, kind, canonical(body)),
      recovery,
    )
  }
  await applyAttachments(
    deps,
    runId,
    transport,
    attachmentRecoveries,
    recoveryIds.length > 0,
    health,
  )
  return executorTransaction(deps.pool, async (client) => {
    await lockRun(client, runId)
    const result = await snapshot(client, runId)
    if (result.state === 'settled_complete' || result.state === 'settled_incomplete') {
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(executorGuards)
          .set({ activeRun: null })
          .where(
            and(
              eq(executorGuards.targetId, plan.targetId),
              eq(executorGuards.originalKey, plan.originalSourceKey),
              eq(executorGuards.activeRun, runId),
            ),
          ),
      )
    }
    return result
  })
}

/**
 * `/1`–`/3` run their effects, then their stock. `/4` runs the catalogue effects, then each stock
 * line followed by its own link and attachments, so a line is attributed before the next starts.
 */
function orderedSteps(plan: EffectsPlan): EffectStep[] {
  if (plan.version !== FOURTH_EFFECTS_VERSION) {
    return [...plan.effects, ...plan.operations]
  }
  return [
    ...catalogueEffects(plan),
    ...plan.operations.flatMap((operation) => [
      operation,
      ...plan.effects.filter(
        (effect) =>
          isFourthEffectKind(effect.kind) && effect.partSubjectId === operation.operationKey,
      ),
    ]),
  ]
}

async function selectedRecoveries(deps: ApplyDependencies, recoveryIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(deps.pool)
      .select()
      .from(supportedRecoveries)
      .where(inArray(supportedRecoveries.id, [...recoveryIds])),
  )
}

async function inspectKnownEffect(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: ReturnType<typeof inventoryTransport>,
  step: EffectStep,
  body: Record<string, string | string[] | null | boolean>,
  recovery: SupportedRecovery,
  current: SupportedState,
  kind: ReturnType<typeof effectStepKind>,
) {
  if (current.remotePks.length !== 1 || !current.createIntentId) {
    throw new Error('unattributed_effect_not_verifiable')
  }
  const remotePk = current.remotePks[0]
  const createIntentId = current.createIntentId
  const result = await performSupportedRequest(
    deps,
    context,
    step,
    'verify',
    { kind, pk: remotePk },
    () => transport.readSupported(context.plan, kind, remotePk),
    recovery,
  )
  if (!result) {
    return
  }
  let outcome: 'matches' | 'missing_or_changed' | 'unavailable' = 'unavailable'
  try {
    outcome =
      result.status === 200 &&
      responsePk(responseObject(result.bytes).pk) === remotePk &&
      fieldsMatch(responseObject(result.bytes), body, replyRules(context.plan.version, kind, true))
        ? 'matches'
        : result.status === 404 || result.status === 200
          ? 'missing_or_changed'
          : 'unavailable'
  } catch {
    outcome = 'unavailable'
  }
  await recordSupportedAssessment(
    deps.pool,
    context.runId,
    effectStepKey(step),
    result.intentId,
    createIntentId,
    outcome,
    remotePk,
  )
}

async function stockWritable(
  pool: Pool,
  plan: EffectsPlan,
  step: { locationOperationKey?: string | null },
  states: SupportedState[],
) {
  const location = step.locationOperationKey
    ? states.find((state) => state.operationKey === step.locationOperationKey)
    : null
  if (location?.verification === 'missing_or_changed' || location?.verification === 'unavailable') {
    return false
  }
  return reusedRecordsUsable(pool, plan)
}
