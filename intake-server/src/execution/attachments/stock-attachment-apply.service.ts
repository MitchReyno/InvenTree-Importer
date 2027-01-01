import type { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { acceptsNamedRecord } from '#/execution/effects/answer-apply.service.ts'
import { checksRecord, recordToCheck } from '#/execution/effects/create-answers.ts'
import type {
  SupportedJournalContext,
  SupportedRecovery,
} from '#/execution/effects/effects-journal.service.ts'
import type { EffectOperation } from '#/execution/effects/effects-plan.ts'
import { performSupportedRequest } from '#/execution/effects/effects-request.service.ts'
import { settleDeletedParent } from '#/execution/effects/deleted-parent.service.ts'
import { supportedStates, type SupportedState } from '#/execution/effects/effects-state.service.ts'
import { dependencyMet } from '#/execution/effects/state-rules.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import {
  recordPartAttachmentAssessment,
  verifyPartAttachment,
} from './part-attachment-apply.service.ts'
import { partAttachmentMultipart } from './part-attachment-wire.ts'

type Transport = ReturnType<typeof inventoryTransport>

/**
 * A `/4` stock attachment (design D6): one multipart upload to `/api/attachment/` naming
 * `stockitem` and the line's confirmed, linked item, confirmed only by its metadata and downloaded
 * bytes, as a Part attachment is. A lost upload with no PK is never uploaded again.
 */
export async function applyStockAttachmentEffect(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectOperation,
  recovery: SupportedRecovery | undefined,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  const attachment = context.plan.attachments.find(
    (item) => stockAttachmentKey(item.artifactKey) === step.operationKey,
  )!
  const {
    artifactKey,
    stockOperationKey: _stock,
    destination: _destination,
    ...version
  } = attachment
  // The line's create, then its link unless receiving it gave the item its key.
  const needed = step.dependencies.map((key) => states.find((state) => state.operationKey === key))
  const [stock] = needed
  const stockPk =
    stock?.certainty === 'confirmed' && stock.remotePks.length === 1 ? stock.remotePks[0] : null

  const verify = async () => {
    const state = (await supportedStates(context.pool, context.runId, context.plan)).find(
      (item) => item.operationKey === step.operationKey,
    )!
    const checked = recordToCheck(state, recovery)
    if (!stockPk || !checked) {
      return
    }
    const verification = await verifyPartAttachment({
      transfer: { version: version as MediaPlanEvidence },
      partPk: stockPk,
      remotePk: checked.remotePk,
      artifactKey,
      modelType: 'stockitem',
      request: (requestKind, spec, send, max) =>
        performSupportedRequest(deps, context, step, requestKind, spec, send, recovery, max),
      metadata: (pk) => transport.readPartAttachmentMetadata(context.plan, pk),
      file: (input) => transport.readPartAttachmentFile(context.plan, input),
    })
    if (verification) {
      await recordPartAttachmentAssessment(
        deps.pool,
        context.runId,
        step.operationKey,
        checked.createIntentId,
        checked.remotePk,
        stockPk,
        verification,
        acceptsNamedRecord(context, recovery, state),
      )
    }
    // The 404 of a record the operator named proves nothing about this upload.
    if (recovery?.kind === 'name_record') {
      return
    }
    await settleDeletedParent(deps, context, step, recovery, verification?.record ?? null, {
      kind: 'get_stock',
      pk: stockPk,
      read: () => transport.readSupported(context.plan, 'create_stock', stockPk),
    })
  }

  if (checksRecord(recovery)) {
    await verify()
    return 'continue'
  }
  if (current.certainty === 'confirmed' || current.conflict) {
    return 'continue'
  }
  if (current.certainty === 'unknown' || states.some((state) => state.certainty === 'unknown')) {
    return 'stop'
  }
  // Only an attributed item gets a file, so an upload never names stock the run can't identify.
  if (!stockPk || !needed.every((item) => dependencyMet(step.kind, item))) {
    return 'continue'
  }
  const destination = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    { kind: 'get_stock', step: 'before_attachment', pk: stockPk },
    () => transport.readSupported(context.plan, 'create_stock', stockPk),
    recovery,
  )
  try {
    if (
      !destination ||
      destination.status !== 200 ||
      responsePk(responseObject(destination.bytes).pk) !== stockPk
    ) {
      return 'stop'
    }
  } catch {
    return 'stop'
  }
  if (!deps.mediaStore) {
    throw new Error('media_storage_unavailable')
  }
  const multipart = partAttachmentMultipart(
    {
      artifactKey,
      partPk: stockPk,
      version: version as MediaPlanEvidence,
      modelType: 'stockitem',
    },
    await deps.mediaStore.read(attachment.blobDigest),
  )
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    {
      kind: 'stock_attachment',
      stockPk,
      artifactKey,
      versionId: attachment.versionId,
      blobDigest: attachment.blobDigest,
      multipartDigest: multipart.digest,
      contentType: multipart.contentType,
      body: {},
    },
    () => transport.sendStockAttachment(context.plan, multipart.body, multipart.contentType),
    recovery,
  )
  await verify()
  return 'continue'
}
