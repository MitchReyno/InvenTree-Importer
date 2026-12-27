import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { SupportedCreateBody } from '#/execution/effects/effects-body.service.ts'
import { acceptsNamedRecord } from '#/execution/effects/answer-apply.service.ts'
import { checksRecord, recordToCheck } from '#/execution/effects/create-answers.ts'
import {
  acceptsAny,
  type AcceptsCheck,
  type SupportedJournalContext,
  type SupportedRecovery,
} from '#/execution/effects/effects-journal.service.ts'
import { performSupportedRequest } from '#/execution/effects/effects-request.service.ts'
import type { EffectStep } from '#/execution/effects/effects-step.ts'
import { effectStepKind } from '#/execution/effects/effects-step.ts'
import { partTransferKey, type PartTransfer } from './part-attachment-plan.ts'
import {
  partAttachmentMetadata,
  partAttachmentMultipart,
  samePartAttachmentBytes,
  type PartAttachmentWire,
} from './part-attachment-wire.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import { lockRun } from '#/execution/authority.service.ts'
import { sha256 } from '#/db/authority.ts'
import { insertPartAttachmentAssessment } from '#/execution/effects/supported-assessments.repository.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { settleDeletedParent } from '#/execution/effects/deleted-parent.service.ts'

export interface PartAttachmentRequest {
  (
    kind: 'read' | 'verify',
    specification: unknown,
    send: () => Promise<Response>,
    maxBytes?: number,
  ): Promise<{ status: number; bytes: Buffer; intentId: string } | null>
}
interface VerificationContext {
  transfer: Pick<PartTransfer, 'version'>
  partPk: string
  remotePk: string
  artifactKey: string
  /** A datasheet fill's comment; omitted for other Part attachments. */
  comment?: string
  /** A `/4` stock attachment's model; `partPk` is then the stock item's PK. */
  modelType?: 'stockitem'
  request: PartAttachmentRequest
  metadata: (pk: string) => Promise<Response>
  file: (input: { pk: string; partPk: string; path: string }) => Promise<Response>
}

/**
 * File reads derive solely from the exact known metadata receipt, never discovery by name.
 * `record` is the attachment's own read, which says whether InvenTree still holds it.
 */
export async function verifyPartAttachment(context: VerificationContext) {
  const wire: PartAttachmentWire = {
    artifactKey: context.artifactKey,
    partPk: context.partPk,
    version: context.transfer.version,
    ...(context.comment === undefined ? {} : { comment: context.comment }),
    ...(context.modelType ? { modelType: context.modelType } : {}),
  }
  const model = context.modelType ? { modelType: context.modelType } : {}
  const metadata = await context.request(
    'verify',
    { kind: 'get_part_attachment', pk: context.remotePk, partPk: context.partPk, ...model },
    () => context.metadata(context.remotePk),
  )
  if (!metadata) {
    return null
  }
  let parsed: ReturnType<typeof partAttachmentMetadata>
  try {
    if (metadata.status !== 200) {
      throw new Error('part_attachment_missing')
    }
    parsed = partAttachmentMetadata(metadata.bytes, context.remotePk, wire)
  } catch {
    return {
      outcome:
        metadata.status === 404 || metadata.status === 200
          ? ('missing_or_changed' as const)
          : ('unavailable' as const),
      resultIntentId: metadata.intentId,
      metadataIntentId: metadata.intentId,
      verifiedDigest: null,
      record: metadata,
    }
  }
  const file = await context.request(
    'verify',
    {
      kind: 'download_part_attachment',
      pk: context.remotePk,
      partPk: context.partPk,
      path: parsed.path,
      metadataIntentId: metadata.intentId,
      blobDigest: context.transfer.version.blobDigest,
      ...model,
    },
    () => context.file({ pk: context.remotePk, partPk: context.partPk, path: parsed.path }),
    20971520,
  )
  if (!file) {
    return null
  }
  const matches = file.status === 200 && samePartAttachmentBytes(file.bytes, wire)
  return {
    outcome: matches
      ? ('matches' as const)
      : file.status === 200 || file.status === 404
        ? ('missing_or_changed' as const)
        : ('unavailable' as const),
    resultIntentId: file.intentId,
    metadataIntentId: metadata.intentId,
    verifiedDigest: matches ? sha256(file.bytes) : null,
    record: metadata,
  }
}

export async function recordPartAttachmentAssessment(
  pool: Pool,
  runId: string,
  operationKey: string,
  createIntentId: string,
  remotePk: string,
  partPk: string,
  verification: Omit<NonNullable<Awaited<ReturnType<typeof verifyPartAttachment>>>, 'record'>,
  accepts: AcceptsCheck = acceptsAny,
) {
  await executorTransaction(pool, async (client) => {
    await lockRun(client, runId)
    if (!(await accepts(client, verification.outcome))) {
      return
    }
    await insertPartAttachmentAssessment(
      client,
      randomUUID(),
      verification,
      createIntentId,
      runId,
      operationKey,
      remotePk,
      partPk,
    )
  })
}

type Transport = ReturnType<typeof inventoryTransport>

/** File confirmation is required even after a successful metadata POST; it never retries the upload. */
export async function applyPartAttachmentEffect(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  body: SupportedCreateBody,
  recovery: SupportedRecovery | undefined,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  const transfer = context.plan.partAttachments.find(
    (item) => partTransferKey(item) === step.operationKey,
  )!
  const partPk = body.model_id as string

  const verify = async () => {
    const state = (await supportedStates(context.pool, context.runId, context.plan)).find(
      (item) => item.operationKey === step.operationKey,
    )!
    const checked = recordToCheck(state, recovery)
    if (!checked) {
      return
    }
    const verification = await verifyPartAttachment({
      transfer,
      partPk,
      remotePk: checked.remotePk,
      artifactKey: transfer.artifactKey,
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
        partPk,
        verification,
        acceptsNamedRecord(context, recovery, state),
      )
    }
    // The 404 of a record the operator named proves nothing about this upload.
    if (recovery?.kind === 'name_record') {
      return
    }
    await settleDeletedParent(deps, context, step, recovery, verification?.record ?? null, {
      kind: 'get_part',
      pk: partPk,
      read: () => transport.read(context.plan, { kind: 'get_part', pk: partPk }),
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
  const destination = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    { kind: 'get_part', pk: partPk },
    () => transport.read(context.plan, { kind: 'get_part', pk: partPk }),
    recovery,
  )
  try {
    if (
      !destination ||
      destination.status !== 200 ||
      responsePk(responseObject(destination.bytes).pk) !== partPk
    ) {
      return 'stop'
    }
  } catch {
    return 'stop'
  }
  if (!deps.mediaStore) {
    throw new Error('media_storage_unavailable')
  }
  const bytes = await deps.mediaStore.read(transfer.version.blobDigest)
  const multipart = partAttachmentMultipart(
    { artifactKey: transfer.artifactKey, partPk, version: transfer.version },
    bytes,
  )
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    {
      kind: effectStepKind(step),
      partPk,
      artifactKey: transfer.artifactKey,
      versionId: transfer.version.versionId,
      blobDigest: transfer.version.blobDigest,
      multipartDigest: multipart.digest,
      contentType: multipart.contentType,
      body: {},
    },
    () => transport.sendPartAttachment(context.plan, multipart.body, multipart.contentType),
    recovery,
  )
  await verify()
  return 'continue'
}
