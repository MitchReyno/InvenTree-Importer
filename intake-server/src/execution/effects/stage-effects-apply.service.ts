import { canonical } from '@invimport/contracts/json'
import { MEDIA_SOURCE_MAX_BYTES } from '@invimport/contracts/media'
import { sha256 } from '#/db/authority.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { partImageMultipart } from '#/execution/company-wire.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import {
  recordPartAttachmentAssessment,
  verifyPartAttachment,
} from '#/execution/attachments/part-attachment-apply.service.ts'
import { partAttachmentMultipart } from '#/execution/attachments/part-attachment-wire.ts'
import type { inventoryTransport, MatchListOperation } from '#/inventory/transport.ts'
import { isDatasheetAttachment } from '#/inventory/datasheet.ts'
import { proveCompleteList } from '#/inventory/complete-list.ts'
import {
  decodeMatchListPage,
  PART_ATTACHMENT_MODEL,
  PART_PARAMETER_MODEL,
  type MatchAttachment,
  type MatchParameter,
} from '#/inventory/match-reads.ts'
import { LIST_MAX_PAGE_SIZE } from '#/inventory/transport.ts'
import { acceptsNamedRecord } from './answer-apply.service.ts'
import { checksRecord, recordToCheck } from './create-answers.ts'
import { settleDeletedParent, type OwnRecordRead } from './deleted-parent.service.ts'
import { confirmedPartPk, parameterModelType } from './effects-body.service.ts'
import {
  closeInterruptedWrites,
  recordSupportedAssessment,
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import type { EffectOperation, EffectsPlan } from './effects-plan.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import {
  DATASHEET_COMMENT,
  STAGE_EFFECT_KINDS,
  gapsFillKey,
  partImageKey,
  type DatasheetFill,
  type ParameterFill,
  type PartImageBinding,
  type StageEffectKind,
} from './stage-effects-scope.ts'

type Transport = ReturnType<typeof inventoryTransport>
type StageStep = EffectOperation & { kind: StageEffectKind }
type StageEffect =
  | { kind: 'part_image'; binding: PartImageBinding }
  | { kind: 'datasheet_fill'; fill: DatasheetFill }
  | { kind: 'parameter_fill'; fill: ParameterFill }

/** The largest retained original, which is the most a Part image download can need. */
const PART_IMAGE_DOWNLOAD_BYTES = MEDIA_SOURCE_MAX_BYTES

type Precondition =
  | { state: 'empty' }
  | { state: 'conflict'; reason: SupportedConflictReason; intentId: string }
  | { state: 'unavailable' }

export function isStageStep(step: { kind?: string }): step is StageStep {
  return STAGE_EFFECT_KINDS.includes(step.kind as StageEffectKind)
}

function stageEffect(plan: EffectsPlan, step: StageStep): StageEffect {
  if (step.kind === 'part_image') {
    const binding = plan.partImages?.find((item) => partImageKey(item) === step.operationKey)
    if (binding) {
      return { kind: 'part_image', binding }
    }
  } else {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === step.operationKey)
    if (fill?.kind === 'datasheet' && step.kind === 'datasheet_fill') {
      return { kind: 'datasheet_fill', fill }
    }
    if (fill?.kind === 'parameter' && step.kind === 'parameter_fill') {
      return { kind: 'parameter_fill', fill }
    }
  }
  throw new Error('stage_effect_binding_missing')
}

/**
 * The Part the effect changes: an existing PK, or this run's confirmed create (else it waits). A
 * verification keeps to the Part its write was sent to, even once that Part reads as missing.
 */
async function targetPart(
  context: SupportedJournalContext,
  effect: StageEffect,
  current: SupportedState,
  verifying: boolean,
) {
  if (effect.kind !== 'part_image') {
    return effect.fill.part
  }
  if (effect.binding.part !== null) {
    return effect.binding.part
  }
  if (verifying && current.remotePks.length === 1) {
    return current.remotePks[0]
  }
  return confirmedPartPk(context.pool, context.runId, context.plan, effect.binding.partSubjectId)
}

/**
 * A Part image or gaps fill: re-read the field it expects to be empty, record a conflict when it
 * is not, otherwise send the one write. InvenTree has no conditional update, so a competing write
 * between that re-read and the write can still be overwritten; the window is stated in the
 * `/3` capability manifest and accepted, not prevented.
 */
export async function applyStageEffect(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: StageStep,
  recovery: SupportedRecovery | undefined,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  const effect = stageEffect(context.plan, step)
  const verifying = checksRecord(recovery)
  const part = await targetPart(context, effect, current, verifying)
  if (!part) {
    return 'continue'
  }

  const settle = (own: OwnRecordRead | null) =>
    settleDeletedParent(deps, context, step, recovery, own, {
      kind: 'get_part',
      pk: part,
      read: () => transport.read(context.plan, { kind: 'get_part', pk: part }),
    })

  if (recovery && verifying) {
    const own = await verifyStageEffect(
      deps,
      context,
      transport,
      step,
      effect,
      part,
      recovery,
      current,
    )
    // The 404 of a record the operator named proves nothing about this fill.
    if (recovery.kind !== 'name_record') {
      await settle(own)
    }
    return 'continue'
  }
  if (current.conflict || current.certainty === 'confirmed') {
    return 'continue'
  }
  if (current.certainty === 'unknown' || states.some((state) => state.certainty === 'unknown')) {
    return 'stop'
  }
  const precondition = await rereadPrecondition(
    deps,
    context,
    transport,
    step,
    effect,
    part,
    recovery,
  )
  if (precondition.state === 'unavailable') {
    return 'stop'
  }
  if (precondition.state === 'conflict') {
    await recordSupportedConflict(
      context.pool,
      context.runId,
      step.operationKey,
      precondition.intentId,
      precondition.reason,
    )
    return 'continue'
  }
  await settle(await sendStageWrite(deps, context, transport, step, effect, part, recovery))
  return 'continue'
}

async function rereadPrecondition(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: StageStep,
  effect: StageEffect,
  part: string,
  recovery: SupportedRecovery | undefined,
): Promise<Precondition> {
  const read = (specification: unknown, send: () => Promise<Response>) =>
    performSupportedRequest(deps, context, step, 'read', specification, send, recovery)

  const destination = await read({ kind: 'get_part', pk: part }, () =>
    transport.read(context.plan, { kind: 'get_part', pk: part }),
  )
  let row: Record<string, unknown>
  try {
    if (!destination || destination.status !== 200) {
      return { state: 'unavailable' }
    }
    row = responseObject(destination.bytes)
    if (responsePk(row.pk) !== part) {
      return { state: 'unavailable' }
    }
  } catch {
    return { state: 'unavailable' }
  }
  if (effect.kind === 'part_image') {
    if (!Object.hasOwn(row, 'image')) {
      return { state: 'unavailable' }
    }
    if (row.image === null || row.image === '') {
      return { state: 'empty' }
    }
    return typeof row.image === 'string'
      ? { state: 'conflict', reason: 'image_present', intentId: destination.intentId }
      : { state: 'unavailable' }
  }
  const kind = effect.kind === 'datasheet_fill' ? 'list_part_attachments' : 'list_part_parameters'
  const operation: MatchListOperation = { kind, part, limit: LIST_MAX_PAGE_SIZE, offset: 0 }
  // Journal bytes are canonical text, so the page bounds are retained as decimal strings.
  const specification = { kind, part, limit: String(LIST_MAX_PAGE_SIZE), offset: '0' }
  const listed = await read(specification, () => transport.matchList(context.plan, operation))
  const page = listed?.status === 200 ? fillPage(effect, part, listed.bytes) : null
  if (!listed || !page) {
    return { state: 'unavailable' }
  }
  // Only a list proved complete (`proveCompleteList`) shows a field empty or a row absent; one
  // that can't be proved is refused, nothing sent.
  if (page === 'unknown') {
    return { state: 'unavailable' }
  }
  if (page.finding && page.finding !== 'expected_row_empty') {
    return { state: 'conflict', reason: page.finding, intentId: listed.intentId }
  }
  if (page.finding === 'expected_row_empty') {
    return { state: 'empty' }
  }
  return effect.kind === 'parameter_fill' && effect.fill.expected.row !== null
    ? { state: 'conflict', reason: 'parameter_missing', intentId: listed.intentId }
    : { state: 'empty' }
}

/**
 * What the Part's attachments or parameters show about the field: strictly decoded (null when
 * malformed). A scoped row can establish presence. Only a complete page can establish absence.
 */
function fillPage(
  effect: Exclude<StageEffect, { kind: 'part_image' }>,
  part: string,
  bytes: Buffer,
) {
  const bounds = { part, limit: LIST_MAX_PAGE_SIZE, offset: 0 }
  if (effect.kind === 'datasheet_fill') {
    const page = decodeMatchListPage({ kind: 'list_part_attachments', ...bounds }, bytes)
    if (!page) {
      return null
    }
    const proof = proveCompleteList([page], { model: PART_ATTACHMENT_MODEL, id: part })
    const finding = datasheetConflict(page.rows)
    if (finding || proof.kind === 'complete') {
      return { finding }
    }
    return 'unknown'
  }
  const page = decodeMatchListPage({ kind: 'list_part_parameters', ...bounds }, bytes)
  if (!page) {
    return null
  }
  const proof = proveCompleteList([page], { model: PART_PARAMETER_MODEL, id: part })
  const finding = parameterConflict(effect.fill, page.rows)
  if (
    proof.kind === 'complete' ||
    finding === 'parameter_filled' ||
    finding === 'parameter_present'
  ) {
    return { finding }
  }
  return 'unknown'
}

/** A datasheet is present by the rule Match and preparation use (`isDatasheetAttachment`). */
function datasheetConflict(rows: MatchAttachment[]): SupportedConflictReason | null {
  return rows.some(isDatasheetAttachment) ? 'datasheet_present' : null
}

/**
 * A create expects no row for the template. An update expects exactly one row for the template,
 * its own, still empty: a populated row for the template is a filled field, and a second empty
 * one makes the field ambiguous. A missing expected row is reported once the page is complete.
 */
function parameterConflict(
  fill: ParameterFill,
  rows: MatchParameter[],
): SupportedConflictReason | 'expected_row_empty' | null {
  const expected = fill.expected
  const forTemplate = rows.filter((row) => row.template === fill.template)
  if (expected.row === null) {
    return forTemplate.length ? 'parameter_present' : null
  }
  if (forTemplate.some((row) => row.data.trim() !== '')) {
    return 'parameter_filled'
  }
  const own = rows.filter((row) => row.pk === expected.row)
  if (own.length === 0) {
    return null
  }
  if (own.length > 1 || own[0].template !== fill.template) {
    return 'parameter_missing'
  }
  return forTemplate.length === 1 ? 'expected_row_empty' : 'parameter_present'
}

/** Where a parameter row belongs: InvenTree names a Part's parameter model `part.part`. */
function parameterDestination(plan: EffectsPlan, fill: ParameterFill, part: string) {
  return { template: fill.template, model_type: parameterModelType(plan), model_id: part }
}

/** Sends the write once, then checks a file; returns the read of its own record, if it made one. */
async function sendStageWrite(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: StageStep,
  effect: StageEffect,
  part: string,
  recovery: SupportedRecovery | undefined,
): Promise<OwnRecordRead | null> {
  if (effect.kind === 'parameter_fill') {
    const fill = effect.fill
    if (fill.expected.row === null) {
      const body = { ...parameterDestination(context.plan, fill, part), data: fill.value }
      await performSupportedRequest(
        deps,
        context,
        step,
        'create',
        { kind: step.kind, body },
        () => transport.sendParameterFill(context.plan, { mode: 'create' }, canonical(body)),
        recovery,
      )
      return null
    }
    const row = fill.expected.row
    const sent = { data: fill.value }
    // The 200 confirms only when it names this row on this Part and template, with the value.
    const confirmed = {
      pk: row,
      ...parameterDestination(context.plan, fill, part),
      data: fill.value,
    }
    await performSupportedRequest(
      deps,
      context,
      step,
      'create',
      { kind: step.kind, updatedPk: row, sent, body: confirmed },
      () => transport.sendParameterFill(context.plan, { mode: 'update', pk: row }, canonical(sent)),
      recovery,
    )
    return null
  }
  if (!deps.mediaStore) {
    throw new Error('media_storage_unavailable')
  }
  if (effect.kind === 'part_image') {
    const version = effect.binding.version
    const multipart = partImageMultipart(
      step.operationKey,
      version,
      await deps.mediaStore.read(version.blobDigest),
    )
    await performSupportedRequest(
      deps,
      context,
      step,
      'create',
      {
        kind: step.kind,
        updatedPk: part,
        versionId: version.versionId,
        blobDigest: version.blobDigest,
        multipartDigest: multipart.digest,
        contentType: multipart.contentType,
        body: { pk: part, image: true },
      },
      () => transport.sendPartImage(context.plan, part, multipart.body, multipart.contentType),
      recovery,
    )
    // As with an attachment, only the downloaded image can confirm the upload, unless it was refused.
    await verifyPartImage(deps, context, transport, step, effect.binding, part, recovery)
    return null
  }
  const fill = effect.fill
  const multipart = partAttachmentMultipart(
    {
      artifactKey: fill.artifactKey,
      partPk: part,
      version: fill.version,
      comment: DATASHEET_COMMENT,
    },
    await deps.mediaStore.read(fill.version.blobDigest),
  )
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    {
      kind: step.kind,
      partPk: part,
      artifactKey: fill.artifactKey,
      versionId: fill.version.versionId,
      blobDigest: fill.version.blobDigest,
      multipartDigest: multipart.digest,
      contentType: multipart.contentType,
      body: {},
    },
    () => transport.sendDatasheet(context.plan, multipart.body, multipart.contentType),
    recovery,
  )
  // A datasheet is confirmed only by its downloaded bytes, so verify it now when its PK came back.
  return verifyDatasheet(deps, context, transport, step, fill, part, recovery)
}

async function verifyDatasheet(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: StageStep,
  fill: DatasheetFill,
  part: string,
  recovery: SupportedRecovery | undefined,
): Promise<OwnRecordRead | null> {
  const state = (await supportedStates(context.pool, context.runId, context.plan)).find(
    (item) => item.operationKey === step.operationKey,
  )!
  const checked = recordToCheck(state, recovery)
  if (!checked) {
    return null
  }
  const verification = await verifyPartAttachment({
    transfer: { version: fill.version },
    partPk: part,
    remotePk: checked.remotePk,
    artifactKey: fill.artifactKey,
    comment: DATASHEET_COMMENT,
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
      part,
      verification,
      acceptsNamedRecord(context, recovery, state),
    )
  }
  return verification?.record ?? null
}

/**
 * An explicit check of the one record an uncertain write could have changed; never a resend.
 * Returns the read of the effect's own record; a Part image has none.
 */
async function verifyStageEffect(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: StageStep,
  effect: StageEffect,
  part: string,
  recovery: SupportedRecovery,
  current: SupportedState,
): Promise<OwnRecordRead | null> {
  const checked = recordToCheck(current, recovery)
  if (!checked) {
    throw new Error('unattributed_effect_not_verifiable')
  }
  const { remotePk, createIntentId } = checked
  if (recovery.kind !== 'name_record') {
    await closeInterruptedWrites(context, step, remotePk)
  }
  if (effect.kind === 'datasheet_fill') {
    return verifyDatasheet(deps, context, transport, step, effect.fill, part, recovery)
  }
  if (effect.kind === 'part_image') {
    await verifyPartImage(deps, context, transport, step, effect.binding, part, recovery)
    return null
  }
  const result = await performSupportedRequest(
    deps,
    context,
    step,
    'verify',
    { kind: step.kind, pk: remotePk },
    () => transport.readSupported(context.plan, step.kind, remotePk),
    recovery,
  )
  if (!result) {
    return null
  }
  let outcome: 'matches' | 'missing_or_changed' | 'unavailable' = 'unavailable'
  try {
    if (result.status === 404) {
      outcome = 'missing_or_changed'
    } else if (result.status === 200) {
      const row = responseObject(result.bytes)
      outcome =
        responsePk(row.pk) === remotePk && writeObserved(effect, part, row)
          ? 'matches'
          : 'missing_or_changed'
    }
  } catch {
    outcome = 'unavailable'
  }
  await recordSupportedAssessment(
    deps.pool,
    context.runId,
    step.operationKey,
    result.intentId,
    createIntentId,
    outcome,
    remotePk,
    acceptsNamedRecord(context, recovery, current),
  )
  return result
}

function samePk(value: unknown, expected: string) {
  try {
    return responsePk(value) === expected
  } catch {
    return false
  }
}

/** The read row is the fill's: on the Part, for the template, holding the value. */
function writeObserved(effect: StageEffect, part: string, row: Record<string, unknown>) {
  if (effect.kind !== 'parameter_fill') {
    return false
  }
  // Reads keep InvenTree's dotted label whichever model type the write sent.
  const destination = { template: effect.fill.template, model_id: part }
  return (
    row.model_type === PART_PARAMETER_MODEL &&
    samePk(row.model_id, destination.model_id) &&
    samePk(row.template, destination.template) &&
    row.data === effect.fill.value
  )
}

/**
 * Reads the Part and downloads the file its `image` names: the image is confirmed only when those
 * bytes are the approved version's. A different or unreadable image stays unknown.
 */
async function verifyPartImage(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: StageStep,
  binding: PartImageBinding,
  part: string,
  recovery: SupportedRecovery | undefined,
) {
  const state = (await supportedStates(context.pool, context.runId, context.plan)).find(
    (item) => item.operationKey === step.operationKey,
  )!
  if (state.rejected || state.remotePks.length !== 1 || !state.createIntentId) {
    return
  }
  const createIntentId = state.createIntentId

  const assess = async (
    outcome: 'matches' | 'missing_or_changed' | 'unavailable',
    resultIntentId: string,
    metadataIntentId: string,
    verifiedDigest: ReturnType<typeof sha256> | null,
  ) => {
    await recordPartAttachmentAssessment(
      deps.pool,
      context.runId,
      step.operationKey,
      createIntentId,
      part,
      part,
      { outcome, resultIntentId, metadataIntentId, verifiedDigest },
    )
  }

  const read = await performSupportedRequest(
    deps,
    context,
    step,
    'verify',
    { kind: 'get_part', pk: part },
    () => transport.read(context.plan, { kind: 'get_part', pk: part }),
    recovery,
  )
  if (!read) {
    return
  }
  let path: string
  try {
    const row = responseObject(read.bytes)
    if (read.status !== 200 || responsePk(row.pk) !== part || typeof row.image !== 'string') {
      throw new Error('part_image_missing')
    }
    path = row.image
  } catch {
    const outcome =
      read.status === 200 || read.status === 404 ? 'missing_or_changed' : 'unavailable'
    await assess(outcome, read.intentId, read.intentId, null)
    return
  }
  const file = await performSupportedRequest(
    deps,
    context,
    step,
    'verify',
    {
      kind: 'download_part_image',
      partPk: part,
      path,
      metadataIntentId: read.intentId,
      blobDigest: binding.version.blobDigest,
    },
    () => transport.readPartImageFile(context.plan, { partPk: part, path }),
    recovery,
    PART_IMAGE_DOWNLOAD_BYTES,
  )
  if (!file) {
    return
  }
  const digest = sha256(file.bytes)
  const matches =
    file.status === 200 &&
    String(file.bytes.length) === binding.version.byteSize &&
    digest.toString('hex') === binding.version.blobDigest
  const outcome = matches
    ? 'matches'
    : file.status === 200 || file.status === 404
      ? 'missing_or_changed'
      : 'unavailable'
  await assess(outcome, file.intentId, read.intentId, matches ? digest : null)
}
