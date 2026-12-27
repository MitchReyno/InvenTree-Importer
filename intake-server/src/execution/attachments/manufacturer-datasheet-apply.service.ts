import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { acceptsNamedRecord } from '#/execution/effects/answer-apply.service.ts'
import { checksRecord, recordToCheck } from '#/execution/effects/create-answers.ts'
import { settleDeletedParent } from '#/execution/effects/deleted-parent.service.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from '#/execution/effects/effects-journal.service.ts'
import type { EffectOperation } from '#/execution/effects/effects-plan.ts'
import {
  performListRead,
  performSupportedRequest,
} from '#/execution/effects/effects-request.service.ts'
import { supportedStates, type SupportedState } from '#/execution/effects/effects-state.service.ts'
import { datasheetStep, dependencyMet } from '#/execution/effects/state-rules.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import { datasheetFinding } from '#/inventory/datasheet.ts'
import { decodeMatchListPage, MANUFACTURER_PART_ATTACHMENT_MODEL } from '#/inventory/match-reads.ts'
import { LIST_MAX_PAGE_SIZE, type inventoryTransport } from '#/inventory/transport.ts'
import { expectedAttachment } from './expected-attachment.ts'
import {
  recordPartAttachmentAssessment,
  verifyPartAttachment,
} from './part-attachment-apply.service.ts'
import { partAttachmentMultipart } from './part-attachment-wire.ts'

type Transport = ReturnType<typeof inventoryTransport>

/**
 * A `/5` datasheet on a manufacturer part: its attachments are listed just before the one upload,
 * and a datasheet this run didn't add is a conflict that sends nothing. InvenTree has no
 * conditional create, so one added between that list and the upload stays beside this one. As any
 * other file, it is confirmed only by its downloaded bytes and never uploaded again.
 */
export async function applyManufacturerDatasheet(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectOperation,
  recovery: SupportedRecovery | undefined,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  const { plan } = context
  const datasheet = datasheetStep(plan, step)!
  const { manufacturerPart, version } = datasheet
  const needed = step.dependencies.map((key) => states.find((state) => state.operationKey === key))
  const target =
    'pk' in manufacturerPart
      ? manufacturerPart.pk
      : createdPk(states.find((state) => state.operationKey === manufacturerPart.operationKey))
  if (!target) {
    return 'continue'
  }
  const wire = expectedAttachment(plan, step, target)!

  const verify = async () => {
    const state = (await supportedStates(context.pool, context.runId, plan)).find(
      (item) => item.operationKey === step.operationKey,
    )!
    const checked = recordToCheck(state, recovery)
    if (!checked) {
      return
    }
    const verification = await verifyPartAttachment({
      ...wire,
      transfer: { version },
      remotePk: checked.remotePk,
      request: (requestKind, spec, send, max) =>
        performSupportedRequest(deps, context, step, requestKind, spec, send, recovery, max),
      metadata: (pk) => transport.readPartAttachmentMetadata(plan, pk),
      file: (input) => transport.readPartAttachmentFile(plan, input),
    })
    if (verification) {
      await recordPartAttachmentAssessment(
        deps.pool,
        context.runId,
        step.operationKey,
        checked.createIntentId,
        checked.remotePk,
        target,
        verification,
        acceptsNamedRecord(context, recovery, state),
      )
    }
    // The 404 of a record the operator named proves nothing about this upload.
    if (recovery?.kind === 'name_record') {
      return
    }
    await settleDeletedParent(deps, context, step, recovery, verification?.record ?? null, {
      kind: 'manufacturer',
      pk: target,
      read: () => transport.readSupported(plan, 'manufacturer', target),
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
  if (!needed.every((state) => dependencyMet(step.kind, state))) {
    return 'continue'
  }
  const destination = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    { kind: 'manufacturer', step: 'before_attachment', pk: target },
    () => transport.readSupported(plan, 'manufacturer', target),
    recovery,
  )
  try {
    if (
      !destination ||
      destination.status !== 200 ||
      responsePk(responseObject(destination.bytes).pk) !== target
    ) {
      return 'stop'
    }
  } catch {
    return 'stop'
  }
  const operation = {
    kind: 'list_manufacturer_part_attachments',
    manufacturer_part: target,
    limit: LIST_MAX_PAGE_SIZE,
    offset: 0,
  } as const
  const listed = await performListRead(deps, context, step, transport, operation, recovery)
  const page = listed?.status === 200 ? decodeMatchListPage(operation, listed.bytes) : null
  // The pages cut from a whole document are on the list by now, and are what it goes beside.
  const own = states.flatMap((state) =>
    state.kind === step.kind && step.dependencies.includes(state.operationKey)
      ? state.remotePks
      : [],
  )
  const scope = { model: MANUFACTURER_PART_ATTACHMENT_MODEL, id: target }
  const found = page ? datasheetFinding(page, scope, own) : 'unknown'
  if (!listed || found === 'unknown') {
    return 'stop'
  }
  if (found === 'present') {
    await recordSupportedConflict(
      deps.pool,
      context.runId,
      step.operationKey,
      listed.intentId,
      'datasheet_present',
    )
    return 'continue'
  }
  if (!deps.mediaStore) {
    throw new Error('media_storage_unavailable')
  }
  const multipart = partAttachmentMultipart(wire, await deps.mediaStore.read(version.blobDigest))
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    {
      kind: 'manufacturer_datasheet',
      manufacturerPartPk: target,
      artifactKey: wire.artifactKey,
      versionId: version.versionId,
      blobDigest: version.blobDigest,
      multipartDigest: multipart.digest,
      contentType: multipart.contentType,
      body: {},
    },
    () => transport.sendManufacturerDatasheet(plan, multipart.body, multipart.contentType),
    recovery,
  )
  await verify()
  return 'continue'
}

/** The one record a create made, whatever an inspection has found of it since. */
function createdPk(create: SupportedState | undefined) {
  return create?.certainty === 'confirmed' && create.remotePks.length === 1
    ? create.remotePks[0]
    : null
}
