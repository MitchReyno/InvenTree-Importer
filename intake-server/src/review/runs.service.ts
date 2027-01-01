import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  selectPreparation,
  selectPreparationLots,
  selectPreparationOutcome,
  selectPreparationReviews,
  selectPrepareCommand,
} from './preparation/preparations.repository.ts'
import { selectPreparationReads } from './target-reads.repository.ts'
import { labelBatchEvidence } from '#/media/reads.service.ts'
import { preparedAgain } from './round-outcomes.service.ts'
import { selectRunIdentity } from './runs.repository.ts'
import { selectStreamHeadText } from '#/db/stream.repository.ts'
import { selectLatestDispatchState } from './dispatches.repository.ts'
import { dispatchWaiting, reportedRunState } from './run-state.ts'
import { partIdentitySatisfies } from '#/inventory/part-identity.ts'
import {
  partAttachmentsPreview,
  recordFileCountsPreview,
  supportedEffectsPreview,
} from './effects-preview.ts'
import { recordFilesRead } from './record-files-read.service.ts'
import { roundOrder } from './purchase-order/round-order.service.ts'
import { matchValidationDigest } from './match/match-receipts.service.ts'
import { requirePartTransferReads } from './part-attachments.service.ts'
import { provenDeleted, supportedStates } from '#/execution/effects/effects-state.service.ts'
import { isRealServerVersion } from '#/execution/effects/effects-version.ts'
import { placedStock } from '#/execution/effects/placed-stock.service.ts'
import { deletedNeed, recordUsable } from '#/execution/effects/state-rules.ts'
import { isStockStepKind } from '#/execution/effects/stock-steps.ts'
import { logicalEffectKey } from '#/execution/effects/effects-plan.ts'
import type { PoolClient } from 'pg'
import {
  validate,
  Id,
  Digest,
  type ManualPreparationResultDto,
  type ManualRunDto,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail, failDamaged } from '#/capture/model.ts'
import { selectionRevoked } from '#/execution/cancellation.service.ts'
import { usesLocationDraft } from './model.ts'
import { partSpecReferences } from '#/capture/part-spec.ts'
import type { CaptureObservationDto, InventoryMappingDto } from '@invimport/contracts'
import { draftsOfParts, partCategoryPk } from './catalogue-bindings.service.ts'
import {
  catalogueDetailReads,
  madeCatalogueReads,
  type MadeBinding,
  madeReceipt,
  requireCatalogueReads,
} from './catalogue-reads.service.ts'
import { requireParameterValueReads } from './parameter-value-reads.service.ts'
import { decodeExecutablePlan } from '#/execution/media-plan.ts'
import { requirePreparationMedia } from './media/media-preparation.service.ts'
import { evidencePreview } from './media/media-preview.ts'
import { snapshot } from '#/execution/authority.service.ts'
import { supportedEffectResultState } from './supported-effect-result.ts'
import type { ManualConfig } from './authority.service.ts'
import type { ReviewBinding } from './authority.service.ts'

function isReviewBinding(value: unknown): value is ReviewBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    Object.keys(record).sort().join(',') === 'digest,reviewId,subjectId' &&
    typeof record.digest === 'string' &&
    new RegExp(Digest.pattern!).test(record.digest) &&
    typeof record.reviewId === 'string' &&
    new RegExp(Id.pattern!).test(record.reviewId) &&
    typeof record.subjectId === 'string' &&
    new RegExp(Id.pattern!).test(record.subjectId)
  )
}

/**
 * The observation a read of a draft's named record matched. The plan holds only the record's PK,
 * and the batch may since have observed it again under another name.
 */
function readObservation(
  observations: readonly CaptureObservationDto[],
  reads: Awaited<ReturnType<typeof selectPreparationReads>>,
  model: string,
  pk: string,
) {
  const receipt = reads
    .find((read) => read.model === model && read.pk === pk)
    ?.receipt_bytes?.toString('utf8')
  const observed = observations.filter((item) => item.model === model && item.pk === pk)
  return (
    observed.find(
      ({ label, mapping }) =>
        canonical({ model, pk, outcome: 'found', label, mapping }) === receipt,
    ) ?? observed[0]
  )
}

export async function retainedPreparation(
  client: PoolClient,
  config: ManualConfig,
  preparationId: string,
) {
  const result = await selectPreparation(client, config, preparationId)
  const row = result[0]
  if (!row) {
    fail('not_found', 404)
  }
  const plan = decodeExecutablePlan(row.plan_bytes, row.plan_digest)
  if (plan.targetId !== config.targetId || plan.contextId !== config.targetContextId) {
    fail('not_found', 404)
  }
  verifyBytes(row.review_bytes, row.review_digest)
  verifyBytes(row.dependency_bytes, row.dependency_digest)
  const outcomeResult = await selectPreparationOutcome(client, row)
  const outcome = outcomeResult[0]
  if (!outcome || outcome.command_id !== row.prepare_command_id) {
    failDamaged('retained_preparation_corrupt')
  }
  verifyBytes(outcome.response_bytes, outcome.response_digest)
  const sealed: unknown = strictJson(outcome.response_bytes.toString('utf8'))
  validate('ManualPreparationResult', sealed)
  const response = sealed as ManualPreparationResultDto
  if (
    response.status !== 'prepared' ||
    canonical(response) !== outcome.response_bytes.toString('utf8') ||
    canonical(response.preparation) !== row.preview_bytes.toString('utf8')
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  const checked = response.preparation
  if (
    isEffectsPlan(plan) &&
    (canonical(checked.supported_effects) !== canonical(supportedEffectsPreview(plan)) ||
      canonical(checked.part_attachments) !==
        canonical(partAttachmentsPreview(plan, checked.effects)) ||
      canonical(checked.record_file_counts ?? null) !==
        canonical(recordFileCountsPreview(plan) ?? null))
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  if (checked.capability !== plan.capability) {
    failDamaged('retained_preparation_corrupt')
  }
  if (plan.version !== 'bench-stock-plan/1') {
    const evidence = plan.evidence.map(evidencePreview)
    if (
      checked.media_inputs_sha256 !== plan.mediaInputsDigest ||
      canonical(checked.evidence) !== canonical(evidence) ||
      !checked.attachments ||
      checked.attachments.length !== plan.attachments.length
    ) {
      failDamaged('retained_preparation_corrupt')
    }
    const labels = await labelBatchEvidence(
      client,
      row.batch_id,
      plan.attachments.map((attachment) => attachment.evidenceId),
    )
    const evidenceLabels = new Map(labels.map((evidence) => [evidence.id, evidence.label]))
    for (const attachment of plan.attachments) {
      const shown = checked.attachments.find(
        (candidate) => candidate.artifact_key === attachment.artifactKey,
      )
      const lot = checked.effects.find((effect) => effect.lot_id === attachment.stockOperationKey)
      const expected = {
        ...evidencePreview(attachment),
        artifact_key: attachment.artifactKey,
        lot_id: attachment.stockOperationKey,
        lot_label: lot?.lot_label,
        evidence_label: evidenceLabels.get(attachment.evidenceId),
        destination: attachment.destination,
      }
      if (!shown || !lot || canonical(shown) !== canonical(expected)) {
        failDamaged('retained_preparation_corrupt')
      }
    }
  } else if (checked.attachments || checked.evidence || checked.media_inputs_sha256) {
    failDamaged('retained_preparation_corrupt')
  }
  if (
    checked.id !== row.id ||
    checked.batch_id !== row.batch_id ||
    checked.plan_sha256 !== row.plan_digest.toString('hex') ||
    checked.review_fingerprint !== row.review_digest.toString('hex') ||
    checked.target_revision !== row.target_revision ||
    checked.effects.length !== plan.operations.length
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  for (const effect of checked.effects) {
    const operation = plan.operations.find((value) => value.operationKey === effect.lot_id)
    if (
      !operation ||
      operation.contributionKey !== effect.contribution_key ||
      operation.quantity !== effect.quantity ||
      operation.part !== effect.part_id ||
      (isEffectsPlan(plan) &&
        operation.part === null &&
        (!('part_operation_key' in effect) ||
          !('partOperationKey' in operation) ||
          operation.partOperationKey !== effect.part_operation_key)) ||
      operation.location !== effect.location_id ||
      (('locationOperationKey' in operation ? operation.locationOperationKey : null) ??
        undefined) !== effect.location_operation_key ||
      operation.barcode !== effect.barcode
    ) {
      failDamaged('retained_preparation_corrupt')
    }
  }
  const operationIds = plan.operations.map((value) => value.operationKey).sort()
  if (
    canonical([...checked.selected_lot_ids].sort()) !== canonical(operationIds) ||
    canonical(checked.effects.map((value) => value.lot_id).sort()) !== canonical(operationIds)
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  const parsedReviews = strictJson(row.review_bytes.toString('utf8'))
  if (
    !Array.isArray(parsedReviews) ||
    parsedReviews.length < 1 ||
    parsedReviews.length > 20 ||
    !parsedReviews.every(isReviewBinding) ||
    new Set(parsedReviews.map((value) => value.subjectId)).size !== parsedReviews.length
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  const reviews = parsedReviews
  if (
    isEffectsPlan(plan) &&
    (plan.parts.some((part) => !reviews.some((review) => review.subjectId === part.subjectId)) ||
      plan.partAttachments.some(
        (transfer) => !reviews.some((review) => review.subjectId === transfer.partSubjectId),
      ))
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  const indexedReviews = await selectPreparationReviews(client, row)
  if (indexedReviews.length !== reviews.length) {
    failDamaged('retained_preparation_corrupt')
  }
  // Lots whose reviewed facts inherit a new-location draft; explicit selections never do.
  const draftLocationLots = new Set<string>()
  for (const binding of reviews) {
    const indexed = indexedReviews.find(
      (value) => value.subject_id === binding.subjectId && value.review_id === binding.reviewId,
    )
    if (!indexed || indexed.actor_id !== config.actorId) {
      failDamaged('retained_preparation_corrupt')
    }
    verifyBytes(indexed.dependency_bytes, indexed.dependency_digest)
    if (indexed.dependency_digest.toString('hex') !== binding.digest) {
      failDamaged('retained_preparation_corrupt')
    }
    if (usesLocationDraft(indexed.dependency_bytes)) {
      draftLocationLots.add(binding.subjectId)
    }
  }
  const indexedLots = await selectPreparationLots(client, row)
  if (
    indexedLots.length !== plan.operations.length ||
    indexedLots.some(
      (value) =>
        value.source_id !== plan.sourceId ||
        !plan.operations.some(
          (operation) =>
            operation.operationKey === value.lot_id &&
            operation.contributionKey === value.contribution_key,
        ) ||
        !reviews.some(
          (binding) => binding.subjectId === value.lot_id && binding.reviewId === value.review_id,
        ),
    )
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  await requirePreparationMedia(
    client,
    row.batch_id,
    row.id,
    plan,
    reviews.map((review) => review.subjectId),
  )
  const commandResult = await selectPrepareCommand(client, config, row)
  const command = commandResult[0]
  if (
    !command ||
    command.deployment_id !== plan.deploymentId ||
    command.target_id !== plan.targetId ||
    command.context_id !== plan.contextId ||
    !command.dependency_bytes.equals(row.dependency_bytes) ||
    !command.review_bytes.equals(row.review_bytes)
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  verifyBytes(command.dependency_bytes, command.dependency_digest)
  verifyBytes(command.review_bytes, command.review_digest)
  const expectedReads = new Map<
    string,
    {
      model: string
      pk: string
      outcome: string
      label: string
      mapping?: InventoryMappingDto
      partIdentity?: { category_id: string; tags?: string[] }
      made?: MadeBinding
    }
  >()
  const catalogue = isEffectsPlan(plan) ? (plan.catalogue ?? []) : []
  // The lot's own validation reads a manufacturer only a change names.
  const partDrafts = isEffectsPlan(plan)
    ? draftsOfParts(catalogue, plan.companies ?? [], plan.parts)
    : []
  for (const read of madeCatalogueReads(partDrafts)) {
    expectedReads.set(`${read.model}:${read.pk}`, { ...read, outcome: 'found', label: '' })
  }
  for (const effect of checked.effects) {
    if (effect.part_id !== null) {
      expectedReads.set(`part:${effect.part_id}`, {
        model: 'part',
        pk: effect.part_id,
        outcome: 'found',
        label: effect.part_label,
      })
    }
    // A reused new-location output is read before the stock create, not at preparation.
    const reusedRecord =
      isEffectsPlan(plan) &&
      draftLocationLots.has(effect.lot_id) &&
      plan.locations?.some((location) => location.prior?.pk === effect.location_id)
    if (effect.location_id && !reusedRecord) {
      expectedReads.set(`location:${effect.location_id}`, {
        model: 'location',
        pk: effect.location_id,
        outcome: 'found',
        label: effect.location_label,
      })
    }
  }
  const reads = await selectPreparationReads(client, row)
  if (isEffectsPlan(plan)) {
    const capture = await captureInTransaction(client, config, row.batch_id)
    for (const location of plan.locations ?? []) {
      const parent = location.spec.parent
      if (parent) {
        const observation = capture.snapshot.observations.find(
          (item) => item.model === 'location' && item.pk === parent,
        )
        expectedReads.set(`location:${parent}`, {
          model: 'location',
          pk: parent,
          outcome: 'found',
          label: observation?.label ?? location.spec.name,
        })
      }
    }
    for (const read of catalogueDetailReads(catalogue, (model, pk) =>
      readObservation(capture.snapshot.observations, reads, model, pk),
    )) {
      expectedReads.set(`${read.model}:${read.pk}`, { ...read, outcome: 'found' })
    }
    for (const part of plan.parts) {
      for (const reference of partSpecReferences(part.spec)) {
        const observation = capture.snapshot.observations.find(
          (item) =>
            item.id === reference.observation_id &&
            item.pk === reference.pk &&
            item.model === reference.model &&
            item.target_context_id === plan.contextId,
        )
        if (!observation?.mapping) {
          failDamaged('retained_preparation_corrupt')
        }
        expectedReads.set(`${reference.model}:${reference.pk}`, {
          model: reference.model,
          pk: reference.pk,
          outcome: 'found',
          label: observation.label,
          mapping: observation.mapping,
        })
      }
      if (part.prior) {
        expectedReads.set(`part:${part.prior.pk}`, {
          model: 'part',
          pk: part.prior.pk,
          outcome: 'found',
          label: part.spec.name,
          partIdentity: {
            category_id: partCategoryPk(part, catalogue),
            tags: part.spec.tags,
          },
        })
      }
    }
  }
  if (reads.length !== expectedReads.size) {
    failDamaged('retained_preparation_corrupt')
  }
  for (const receipt of reads) {
    const expected = expectedReads.get(`${receipt.model}:${receipt.pk}`)
    if (
      !expected ||
      receipt.outcome !== 'found' ||
      !receipt.receipt_bytes ||
      !receipt.receipt_digest
    ) {
      failDamaged('retained_preparation_corrupt')
    }
    verifyBytes(receipt.receipt_bytes, receipt.receipt_digest)
    let expectedReceipt: unknown = expected
    if (expected.made) {
      expectedReceipt = madeReceipt(catalogue, expected.made, receipt.receipt_bytes)
    } else if (expected.partIdentity) {
      const value: unknown = strictJson(receipt.receipt_bytes.toString('utf8'))
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !('partIdentity' in value) ||
        !partIdentitySatisfies(value.partIdentity, expected.partIdentity)
      ) {
        failDamaged('retained_preparation_corrupt')
      }
      expectedReceipt = { ...expected, partIdentity: value.partIdentity }
    }
    if (receipt.receipt_bytes.toString('utf8') !== canonical(expectedReceipt)) {
      failDamaged('retained_preparation_corrupt')
    }
  }
  if (isEffectsPlan(plan)) {
    await requirePartTransferReads(client, row.batch_id, row.prepare_command_id, plan)
    await requireCatalogueReads(
      client,
      { batchId: row.batch_id, commandId: row.prepare_command_id },
      catalogue,
      plan.companies ?? [],
    )
    await requireParameterValueReads(
      client,
      { batchId: row.batch_id, commandId: row.prepare_command_id },
      plan.parts,
    )
  }
  if (
    row.match_validation_digest &&
    !row.match_validation_digest.equals(
      await matchValidationDigest(client, row.batch_id, row.prepare_command_id),
    )
  ) {
    failDamaged('retained_preparation_corrupt')
  }
  return { row, plan, preview: checked }
}

export async function runIdentity(client: PoolClient, config: ManualConfig, runId: string) {
  const result = await selectRunIdentity(client, config, runId)
  const row = result[0]
  if (!row) {
    fail('not_found', 404)
  }
  const preparation = await retainedPreparation(client, config, row.preparation_id)
  return { row, preparation }
}

/**
 * Whether a newer cancellation revoked the latest dispatch: queued, the runner settles it and sends
 * nothing; running, each request it still wants is refused (`authorizeSupportedRequest`).
 */
async function revokedDispatch(
  client: PoolClient,
  runId: string,
  latest: { state: string; recoveryBytes: Buffer } | undefined,
) {
  if (latest?.state !== 'queued' && latest?.state !== 'running') {
    return false
  }
  const recovery: unknown = strictJson(latest.recoveryBytes.toString('utf8'))
  if (!Array.isArray(recovery) || recovery.some((value) => typeof value !== 'string')) {
    failDamaged('retained_preparation_corrupt')
  }
  return selectionRevoked(client, runId, recovery as string[])
}

export async function manualRunSnapshot(
  client: PoolClient,
  config: ManualConfig,
  runId: string,
): Promise<ManualRunDto> {
  const { row, preparation } = await runIdentity(client, config, runId)
  const journal = await snapshot(client, runId)
  const dispatchResult = await selectLatestDispatchState(client, runId)
  const dispatchState = dispatchResult[0]?.state ?? 'not_requested'
  const dispatch = {
    state: dispatchState,
    safeCode: dispatchResult[0]?.safeCode ?? null,
    revoked: await revokedDispatch(client, runId, dispatchResult[0]),
  }
  const waiting = dispatchWaiting(dispatch)
  const state = reportedRunState(journal.state, dispatch)
  const supported = isEffectsPlan(preparation.plan)
    ? await supportedStates(client, runId, preparation.plan)
    : null
  // What the real server does with a line that gives no location (`placedStock`).
  const placed =
    isEffectsPlan(preparation.plan) && isRealServerVersion(preparation.plan.version) && supported
      ? await placedStock(client, runId, preparation.plan, supported)
      : new Map<string, string | null>()
  const operations = journal.operations.map((operation) => {
    const effect = preparation.preview.effects.find(
      (value) => value.lot_id === operation.operationKey,
    )
    if (!effect) {
      failDamaged('retained_preparation_corrupt')
    }
    const location = placed.get(operation.operationKey)
    return {
      operation_key: operation.operationKey,
      lot_id: effect.lot_id,
      lot_label: effect.lot_label,
      quantity: effect.quantity,
      certainty: operation.certainty,
      remote_pk: operation.remotePk,
      part_label: effect.part_label,
      location_label: effect.location_label,
      ...(location === undefined ? {} : { unplaced: { location_pk: location } }),
      // TODO(#1345): a stock plan interrupted before its first request is offered nothing here.
      // From the journal, not the projection: an interrupted dispatch whose create was never sent
      // is recovered by an explicit original-run selection, like an effect's.
      recovery_allowed:
        !isEffectsPlan(preparation.plan) &&
        journal.state === 'settled_incomplete' &&
        dispatchState !== 'running' &&
        dispatchState !== 'queued' &&
        operation.certainty === 'none',
    }
  })
  const attachments = journal.attachments.map((attachment) => {
    const effect = preparation.preview.effects.find(
      (value) => value.lot_id === attachment.stockOperationKey,
    )
    if (!effect) {
      failDamaged('retained_preparation_corrupt')
    }
    const stock = journal.operations.find(
      (value) => value.operationKey === attachment.stockOperationKey,
    )
    const inactive = dispatchState !== 'running' && dispatchState !== 'queued'
    let recoveryAction: 'repair_attachment' | 'verify_attachment' | null = null
    if (inactive && stock?.certainty === 'confirmed') {
      if (attachment.certainty !== 'none') {
        recoveryAction = 'verify_attachment'
      } else if (journal.state !== 'recovery_required') {
        recoveryAction = 'repair_attachment'
      }
    }
    return {
      artifact_key: attachment.artifactKey,
      lot_id: effect.lot_id,
      lot_label: effect.lot_label,
      version_id: attachment.versionId,
      blob_sha256: attachment.blobDigest,
      byte_size: attachment.byteSize,
      kind: attachment.kind,
      certainty: attachment.certainty,
      remote_pk: attachment.remotePk,
      verification: attachment.verification,
      recovery_action: recoveryAction,
    }
  })
  const certainties = new Set([...operations, ...attachments].map((value) => value.certainty))
  const effectCertainty = certainties.size > 1 ? 'mixed' : (operations[0]?.certainty ?? 'none')
  const streamResult = await selectStreamHeadText(client, row.stream_id)
  const deleted = supported ? await provenDeleted(client, runId) : null
  const inactive = dispatchState !== 'running' && dispatchState !== 'queued'
  const partOutputs = isEffectsPlan(preparation.plan)
    ? preparation.plan.parts.map((part) => {
        const output = supported!.find(
          (item) => item.operationKey === logicalEffectKey(part.subjectId, 'create_part'),
        )
        const priorDeleted =
          part.prior !== null && deleted!.has({ model: 'Part', pk: part.prior.pk })
        return {
          label: part.spec.name,
          operation_key: logicalEffectKey(part.subjectId, 'create_part'),
          part_subject_id: part.subjectId,
          spec_sha256: part.specDigest,
          certainty: part.prior ? ('confirmed' as const) : output!.certainty,
          remote_pks: part.prior ? [part.prior.pk] : output!.remotePks,
          usable: part.prior ? !priorDeleted : recordUsable(output),
          ...(priorDeleted || output?.recordDeleted ? { deleted: true as const } : {}),
          verification: output?.verification ?? null,
        }
      })
    : null

  // A stock step names the confirmed item of the stock line it depends on.
  const lineItem = (item: { kind: string }, stockKey: string | undefined) => {
    const line = supported?.find((state) => state.operationKey === stockKey)
    const lineCreatedOneItem = line?.certainty === 'confirmed' && line.remotePks.length === 1
    if (!isStockStepKind(item.kind) || !lineCreatedOneItem) {
      return {}
    }
    return { stock_item: line.remotePks[0] }
  }

  const again =
    isEffectsPlan(preparation.plan) && supported
      ? await preparedAgain(client, config, {
          runId,
          batchId: row.batch_id,
          plan: preparation.plan,
          states: supported,
        })
      : null
  const supportedEffects = supported?.map((item) => {
    const effect = isEffectsPlan(preparation.plan)
      ? preparation.plan.effects.find((effect) => effect.operationKey === item.operationKey)
      : undefined
    const need = isEffectsPlan(preparation.plan)
      ? deletedNeed(preparation.plan, supported, item)
      : undefined
    const stock = preparation.preview.effects.find((stock) => stock.lot_id === item.operationKey)
    return {
      operation_key: item.operationKey,
      part_subject_id: effect?.partSubjectId ?? stock?.lot_id ?? item.operationKey,
      kind: item.kind as SupportedEffectResultDto['kind'],
      label:
        preparation.preview.supported_effects?.find(
          (effect) => effect.operation_key === item.operationKey,
        )?.label ??
        stock?.lot_label ??
        item.kind,
      dependencies: effect?.dependencies ?? [],
      inputs: effect?.input ?? {},
      certainty: item.certainty,
      remote_pks: item.remotePks,
      verification: item.verification,
      ...(item.rejected ? { rejected: true as const } : {}),
      ...(item.refusedFields.length ? { refused_fields: item.refusedFields } : {}),
      ...lineItem(item, effect?.dependencies[0]),
      ...supportedEffectResultState(
        item,
        { inactive, recoveryRequired: journal.state === 'recovery_required' },
        supported,
      ),
      ...(need ? { deleted_need: need.operationKey } : {}),
      ...again?.get(item.operationKey),
    }
  })
  const recordFiles =
    isEffectsPlan(preparation.plan) &&
    (await recordFilesRead(client, config, {
      runId,
      plan: preparation.plan,
      states: supported!,
      dispatch: dispatchResult[0],
      cancelled: journal.cancellationRequested,
      archive: preparation.preview.evidence_archive,
    }))
  const order =
    isEffectsPlan(preparation.plan) &&
    (await roundOrder(
      client,
      { runId, plan: preparation.plan, states: supported! },
      preparation.preview.order_plan,
    ))
  const result: ManualRunDto = {
    run_id: runId,
    batch_id: row.batch_id,
    approval_id: row.approval_id,
    preparation_id: row.preparation_id,
    round_number: row.round_number,
    approved_at: row.approved_at.toISOString(),
    capability: preparation.preview.capability,
    revision: row.revision,
    state,
    effect_certainty: effectCertainty,
    confirmed_stock_ids: journal.confirmedStockIds,
    attributed_stock_ids: journal.attributedStockIds,
    cancellation_requested: journal.cancellationRequested,
    dispatch_state: dispatchState,
    ...(waiting ? { dispatch_waiting: waiting } : {}),
    operations,
    ...(isEffectsPlan(preparation.plan)
      ? { part_attachments: preparation.preview.part_attachments }
      : {}),
    ...(partOutputs && supportedEffects
      ? { part_outputs: partOutputs, supported_effects: supportedEffects }
      : {}),
    ...(preparation.plan.version !== 'bench-stock-plan/1' ? { attachments } : {}),
    ...(recordFiles ? { record_files: recordFiles } : {}),
    ...(order ? { round_order: order } : {}),
    cursor: { stream_id: row.stream_id, sequence: streamResult[0].head },
  }
  validate('ManualRun', result)
  return result
}
