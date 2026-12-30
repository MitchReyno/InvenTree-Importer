import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { applyAttachments } from '#/execution/attachments/attachment-apply.service.ts'
import { selectSelectedAttachmentRecoveries } from '#/execution/attachments/attachment-recoveries.repository.ts'
import { releaseEffectsGuard } from '#/execution/guards.repository.ts'
import { selectSupportedRecoveries } from './supported-recoveries.repository.ts'
import { lockRun, snapshot } from '#/execution/authority.service.ts'
import { supportedCreateBody, type SupportedCreateBody } from './effects-body.service.ts'
import { sentCreateBody } from './effects-sent-body.service.ts'
import { reusedRecordsUsable } from './effects-index.service.ts'
import { companyMultipart } from '#/execution/company-wire.ts'
import { fieldsMatch, replyRules } from './effects-evidence.ts'
import {
  recordSupportedAssessment,
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { acceptsNamedRecord, applyCreateAnswer } from './answer-apply.service.ts'
import { checksRecord, isCreateAnswer, recordToCheck } from './create-answers.ts'
import { companyPartAbsent, isCompanyPartStep } from './company-part-absence.service.ts'
import { claimsReader } from '#/execution/claims.service.ts'
import { earlierStockAbsent } from './earlier-stock.service.ts'
import { settleDeletedCreate } from './deleted-parent.service.ts'
import { cataloguePreconditions } from './effects-preconditions.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { catalogueEffects, type EffectOperation, type EffectsPlan } from './effects-plan.ts'
import { applyOrderStep } from './order-apply.service.ts'
import { orderReadyForStock } from './order-gate.service.ts'
import { isKeyedCreate, isOrderAction, isReceivedLot, orderLotOf } from './order-steps.ts'
import { isOrderStepKind } from './purchase-order-plan.ts'
import { recoverReceive, sendReceive } from './receive-apply.service.ts'
import { isRealServerVersion } from './effects-version.ts'
import { isStockStepKind, type StockStepKind } from './stock-steps.ts'
import { applyStockTags } from './stock-tags.service.ts'
import { stockCreateWire } from './stock-line-details.ts'
import { applyStockLink, scanBeforeCreate } from './stock-attribution.service.ts'
import { applyManufacturerDatasheet } from '#/execution/attachments/manufacturer-datasheet-apply.service.ts'
import { applyStockAttachmentEffect } from '#/execution/attachments/stock-attachment-apply.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { neverSent } from './state-rules.ts'
import { provenOlder } from './stock-age.ts'
import type { EffectStep } from './effects-step.ts'
import { effectStepKey, effectStepKind } from './effects-step.ts'
import { applyPartAttachmentEffect } from '#/execution/attachments/part-attachment-apply.service.ts'
import { applyStageEffect, isStageStep } from './stage-effects-apply.service.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import { executorTransaction } from '#/execution/transaction.ts'

/** Steps whose own service reads, sends and checks; the rest are plain creates. */
const OWN_STEPS = {
  link_stock_barcode: applyStockLink,
  stock_tags: applyStockTags,
  stock_attachment: applyStockAttachmentEffect,
  manufacturer_datasheet: applyManufacturerDatasheet,
} satisfies Record<
  Exclude<StockStepKind, 'stock_note'> | 'manufacturer_datasheet',
  typeof applyStockLink
>

function hasOwnStep(kind: string): kind is keyof typeof OWN_STEPS {
  return Object.hasOwn(OWN_STEPS, kind)
}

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
  const attachmentRecoveries = await selectSelectedAttachmentRecoveries(deps.pool, recoveryIds)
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
  const earlierClaims = claimsReader(deps.pool)
  for (const step of orderedSteps(plan)) {
    const recovery = selected.find((row) => row.operationKey === effectStepKey(step))
    if (recoveryIds.length && !recovery) {
      continue
    }
    const states = await supportedStates(deps.pool, runId, plan)
    const current = states.find((state) => state.operationKey === effectStepKey(step))!
    if (neverSent(current) || current.rejected) {
      continue
    }
    if (recovery && isCreateAnswer(recovery.kind)) {
      const next = await applyCreateAnswer(deps, context, transport, step, recovery, current)
      if (next === 'done') {
        continue
      }
    }
    if ('kind' in step && isStageStep(step)) {
      const next = await applyStageEffect(deps, context, transport, step, recovery, current, states)
      if (next === 'stop') {
        break
      }
      continue
    }
    // A note has no step of its own: it is one plain create, so it takes the path below.
    if ('kind' in step && hasOwnStep(step.kind)) {
      const next = await OWN_STEPS[step.kind](
        deps,
        context,
        transport,
        step,
        recovery,
        current,
        states,
      )
      if (next === 'stop') {
        break
      }
      continue
    }
    const work = { deps, context, transport, recovery }
    const named = checksRecord(recovery) && recordToCheck(current, recovery) !== null
    // A record with an ID is checked as any other is; the rest of an order's steps are its own.
    if ('kind' in step && (isOrderAction(step.kind) || (isKeyedCreate(step.kind) && !named))) {
      if ((await applyOrderStep({ ...work, step }, current, states)) === 'stop') {
        break
      }
      continue
    }
    const received = !('kind' in step) && isReceivedLot(plan, step.operationKey)
    if (received && recovery && recovery.kind !== 'resume_effect' && !named) {
      if ((await recoverReceive({ ...work, step }, current, states)) === 'stop') {
        break
      }
      continue
    }
    // A verification checks the record against the create that made it, whatever has changed since.
    const body = checksRecord(recovery)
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
    if (recovery && checksRecord(recovery)) {
      await inspectKnownEffect(deps, context, transport, step, body, recovery, current, kind)
      continue
    }
    if (current.certainty === 'confirmed' || current.conflict) {
      continue
    }
    if (current.certainty === 'unknown' || states.some((state) => state.certainty === 'unknown')) {
      break
    }
    if (current.dependencyUnconfirmed && orderLotOf(plan, step.operationKey)) {
      continue
    }
    // New stock waits while its new location or any reused record has failed an inspection.
    if (!('kind' in step) && !(await stockWritable(deps.pool, plan, step, states))) {
      continue
    }
    const precondition = await cataloguePreconditions(
      deps,
      context,
      transport,
      step,
      body,
      recovery,
    )
    if (precondition.state === 'unavailable') {
      break
    }
    if (precondition.state === 'ruled_out') {
      continue
    }
    if (precondition.state === 'conflict') {
      const { intentId, reason } = precondition
      await recordSupportedConflict(deps.pool, runId, step.operationKey, intentId, reason)
      continue
    }
    if ('kind' in step && isCompanyPartStep(step)) {
      const next = await companyPartAbsent(deps, context, transport, step, body, recovery)
      if (next === 'stop') {
        break
      }
      if (next === 'conflict') {
        continue
      }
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
    if (isRealServerVersion(plan.version) && !('kind' in step)) {
      const scanned = await scanBeforeCreate(deps, context, transport, step, recovery)
      if (scanned === 'stop') {
        break
      }
      if (scanned === 'skip') {
        continue
      }
    }
    if (!('kind' in step)) {
      const next = await earlierStockAbsent(deps, context, transport, step, recovery, earlierClaims)
      if (next === 'stop') {
        break
      }
      if (next === 'conflict') {
        continue
      }
      const ready = await orderReadyForStock({ ...work, step }, states)
      if (ready.state === 'unavailable') {
        break
      }
      if (ready.state === 'conflict') {
        await recordSupportedConflict(
          deps.pool,
          runId,
          step.operationKey,
          ready.intentId,
          ready.reason,
        )
      }
      if (ready.state !== 'expected') {
        continue
      }
      if (received) {
        await sendReceive({ ...work, step }, body, states)
        continue
      }
    }
    await performSupportedRequest(
      deps,
      context,
      step,
      'create',
      { kind, body },
      () => transport.sendSupported(plan, kind, wireBody(kind, body)),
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
      await releaseEffectsGuard(client, plan, runId)
    }
    return result
  })
}

function wireBody(kind: ReturnType<typeof effectStepKind>, body: SupportedCreateBody) {
  if (kind === 'stock_note' || kind === 'order_note') {
    return JSON.stringify({ ...body, model_id: Number(body.model_id) })
  }
  return kind === 'create_stock' ? stockCreateWire(body) : canonical(body)
}

/**
 * `/1`–`/3` run their effects, then their stock. Later ones run the catalogue effects, then each
 * stock line followed by its own link, tags, note and attachments, so a line is attributed before the
 * next starts. An order is completed last, once all its stock is received.
 */
function orderedSteps(plan: EffectsPlan): EffectStep[] {
  if (!isRealServerVersion(plan.version)) {
    return [...plan.effects, ...plan.operations]
  }

  const completes = (effect: EffectOperation) => effect.kind === 'complete_order'

  return [
    ...catalogueEffects(plan),
    ...plan.effects.filter((effect) => isOrderStepKind(effect.kind) && !completes(effect)),
    ...plan.operations.flatMap((operation) => [
      operation,
      ...plan.effects.filter(
        (effect) => isStockStepKind(effect.kind) && effect.partSubjectId === operation.operationKey,
      ),
    ]),
    ...plan.effects.filter(completes),
  ]
}

async function selectedRecoveries(deps: ApplyDependencies, recoveryIds: readonly string[]) {
  return selectSupportedRecoveries(deps.pool, recoveryIds)
}

/**
 * Checks a create against the record it made, or one the operator named for it. A record it made
 * that InvenTree says is deleted settles an unknown; a named one proves nothing by its 404.
 */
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
  const checked = recordToCheck(current, recovery)
  if (!checked) {
    throw new Error('unattributed_effect_not_verifiable')
  }
  const { remotePk, createIntentId } = checked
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
  const facts = current.answerFacts

  // Stock older than the send can equal what was sent and still not be what it made.
  const older = (row: Record<string, unknown>) =>
    recovery.kind === 'name_record' &&
    kind === 'create_stock' &&
    facts !== null &&
    provenOlder({ pk: remotePk, created: row.creation_date }, facts.sentAt, facts.heldBefore)

  try {
    outcome =
      result.status === 200 &&
      responsePk(responseObject(result.bytes).pk) === remotePk &&
      fieldsMatch(
        responseObject(result.bytes),
        body,
        replyRules(context.plan.version, kind, current),
      ) &&
      !older(responseObject(result.bytes))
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
    acceptsNamedRecord(context, recovery, current),
  )
  if (recovery.kind !== 'name_record') {
    await settleDeletedCreate(deps, context, current, result)
  }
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
  // TODO(#1335): a reused location found deleted by its own run skips the line but keeps its offer.
  return reusedRecordsUsable(pool, plan)
}
