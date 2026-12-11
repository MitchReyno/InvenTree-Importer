import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.ts'
import type { SupportedState } from '#/execution/effects/effects-state.ts'
import type { SupportedCreateBody } from '#/execution/effects/effects-body.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from '#/execution/effects/effects-journal.ts'
import { performSupportedRequest } from '#/execution/effects/effects-request.ts'
import type { EffectStep } from '#/execution/effects/effects-step.ts'
import { effectStepKey, effectStepKind } from '#/execution/effects/effects-step.ts'
import { partTransferKey, type PartTransfer } from './part-attachment-plan.ts'
import {
  partAttachmentMetadata,
  partAttachmentMultipart,
  samePartAttachmentBytes,
  type PartAttachmentWire,
} from './part-attachment-wire.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import { lockRun } from '#/execution/authority.ts'
import { sha256 } from '#/db/authority.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { supportedAssessments } from '#/execution/schema.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import { supportedStates } from '#/execution/effects/effects-state.ts'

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

/** File reads derive solely from the exact known metadata receipt, never discovery by name. */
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
  }
}

export async function recordPartAttachmentAssessment(
  pool: Pool,
  runId: string,
  operationKey: string,
  createIntentId: string,
  remotePk: string,
  partPk: string,
  verification: NonNullable<Awaited<ReturnType<typeof verifyPartAttachment>>>,
) {
  await executorTransaction(pool, async (client) => {
    await lockRun(client, runId)
    await executeDatabaseQuery(
      queryDatabase(client).insert(supportedAssessments).values({
        id: randomUUID(),
        intentId: verification.resultIntentId,
        createIntentId,
        runId,
        operationKey,
        outcome: verification.outcome,
        remotePk,
        metadataIntentId: verification.metadataIntentId,
        verifiedDigest: verification.verifiedDigest,
        observedModelId: partPk,
      }),
    )
  })
}

/** The record a `/4` attachment belongs to, and how to read it. */
export interface AttachmentParent {
  specification: { kind: 'get_part' | 'get_stock'; step: 'attachment_parent'; pk: string }
  read: () => Promise<Response>
}

/** InvenTree's 404 for a route it doesn't know (`legacy_stock_attachment_route.json`). */
const UNKNOWN_ROUTE_DETAIL = 'API endpoint not found'

/**
 * Whether a 404 says the record is gone: a JSON `detail` other than the unknown-route one. The
 * deleted-record body is unrecorded until `write-to-real-inventree` task 7 records it.
 */
function recordGone(bytes: Buffer) {
  let detail: unknown
  try {
    detail = responseObject(bytes).detail
  } catch {
    return false
  }
  return typeof detail === 'string' && detail !== UNKNOWN_ROUTE_DETAIL
}

/**
 * A `/4` attachment left unknown that its verification didn't find reads its record. A 404 that
 * says the record is gone means InvenTree deleted it, and its attachments with it, so the upload
 * settles as never attached; any other answer leaves it unknown for a later verification.
 */
export async function settleMissingParent(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  step: EffectStep,
  recovery: SupportedRecovery | undefined,
  parent: AttachmentParent,
) {
  const read = await performSupportedRequest(
    deps,
    context,
    step,
    'verify',
    parent.specification,
    parent.read,
    recovery,
  )
  if (read?.status !== 404 || !recordGone(read.bytes)) {
    return
  }
  await recordSupportedConflict(
    deps.pool,
    context.runId,
    effectStepKey(step),
    read.intentId,
    'attachment_parent_missing',
  )
}

/** Whether a verification that found no match should read the attachment's record. */
export function parentCheckDue(
  plan: SupportedJournalContext['plan'],
  state: SupportedState,
  verification: { outcome: string } | null,
) {
  const unknownUnmatched =
    state.certainty === 'unknown' && verification !== null && verification.outcome !== 'matches'
  return plan.version === 'bench-effects-plan/4' && unknownUnmatched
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
    if (state.remotePks.length !== 1 || !state.createIntentId) {
      return
    }
    const verification = await verifyPartAttachment({
      transfer,
      partPk,
      remotePk: state.remotePks[0],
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
        state.createIntentId,
        state.remotePks[0],
        partPk,
        verification,
      )
    }
    if (parentCheckDue(context.plan, state, verification)) {
      const parent: AttachmentParent = {
        specification: { kind: 'get_part', step: 'attachment_parent', pk: partPk },
        read: () => transport.read(context.plan, { kind: 'get_part', pk: partPk }),
      }
      await settleMissingParent(deps, context, step, recovery, parent)
    }
  }

  // TODO(#632): under `/3`, an unknown upload whose Part was deleted is offered this verify forever.
  if (recovery?.kind === 'verify_effect') {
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
