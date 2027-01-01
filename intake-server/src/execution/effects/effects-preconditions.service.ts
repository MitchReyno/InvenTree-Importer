import { priorTransferComment } from '#/execution/attachments/part-attachment-index.service.ts'
import type {
  CaptureObservationDto,
  InventoryModelDto,
  InventoryPartSpecDto,
} from '@invimport/contracts'
import { decodeInventoryObservation, readKind } from '#/capture/read.ts'
import { partSpecReferences, validatePartSpec } from '#/capture/part-spec.ts'
import { partIdentitySatisfies } from '#/inventory/part-identity.ts'
import type { ReadOperation } from '#/inventory/transport.ts'
import {
  attributedCreatePks,
  plannedCategoryPk,
  plannedPartSpec,
  usablePks,
} from './catalogue-body.ts'
import { isCatalogueCreateKind, planDrafts } from './catalogue-plan.ts'
import {
  companyRoleFinding,
  partPurchaseableFinding,
  type CompanyPartRole,
} from './company-part-target.ts'
import { supportedStates } from './effects-state.service.ts'
import { logicalEffectKey, type EffectsPlan } from './effects-plan.ts'
import type { SupportedCreateBody } from './effects-body.service.ts'
import type {
  Precondition,
  SupportedJournalContext,
  SupportedRecovery,
} from './effects-journal.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import type { EffectStep } from './effects-step.ts'
import { effectStepKind } from './effects-step.ts'
import { orderTakes } from './order-gate.service.ts'
import { isCompanyPartKind, type CompanyPartKind } from './existing-part-changes.ts'
import { verifyPartAttachment } from '#/execution/attachments/part-attachment-apply.service.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'

type Transport = ReturnType<typeof inventoryTransport>
/** A record the create names: from the catalogue, or a manufacturer part. */
type PreconditionRead = ReadOperation | { kind: 'manufacturer'; pk: string }
const UNAVAILABLE: Precondition = { state: 'unavailable' }

/**
 * Reads again what a create names. Only a company part added to an existing Part settles as a
 * conflict here; any other create InvenTree would refuse stops the run, unsent.
 */
export async function cataloguePreconditions(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  body: SupportedCreateBody,
  recovery: SupportedRecovery | undefined,
): Promise<Precondition> {
  const kind = effectStepKind(step)
  if (kind === 'stock_note') {
    return noteItemHeld(deps, context, transport, step, body, recovery)
  }
  if (kind === 'order_note') {
    const states = await supportedStates(context.pool, context.runId, context.plan)
    return orderTakes({ deps, context, transport, step, recovery }, states)
  }
  const part = await plannedPart(context, step, body)
  if (!part) {
    return UNAVAILABLE
  }
  const reads = catalogueReads(part, body, kind)
  const mappings: CaptureObservationDto[] = []
  for (const read of reads) {
    const result = await performSupportedRequest(
      deps,
      context,
      step,
      'read',
      read,
      () =>
        read.kind === 'manufacturer'
          ? transport.readSupported(context.plan, read.kind, read.pk)
          : transport.read(context.plan, read),
      recovery,
    )
    try {
      if (
        !result ||
        result.status !== 200 ||
        responsePk(responseObject(result.bytes).pk) !== read.pk
      ) {
        return UNAVAILABLE
      }
      if (isCompanyPartKind(kind) && read.kind !== 'manufacturer') {
        const finding = companyPartFinding(kind, read, result.bytes)
        if (finding === 'held') {
          continue
        }
        return finding === 'unknown'
          ? UNAVAILABLE
          : { state: 'conflict', reason: finding, intentId: result.intentId }
      }
      if (!mappingAllowsCreate(kind, read, result.bytes, context.plan, part, body, mappings)) {
        return UNAVAILABLE
      }
    } catch {
      return UNAVAILABLE
    }
  }
  if (part.spec) {
    try {
      validatePartSpec(part.spec, context.plan.contextId, mappings)
    } catch {
      return UNAVAILABLE
    }
  }
  if (
    kind === 'create_stock' &&
    !(await knownPartAttachmentsMatch(deps, context, transport, step, body, recovery))
  ) {
    return UNAVAILABLE
  }
  return { state: 'expected' }
}

/**
 * Whether the item a note goes on is still there. InvenTree saves a note for one that isn't
 * (`note_create_item_missing.json`), so only this read, whose 404 rules the note out, says so.
 */
async function noteItemHeld(
  ...[deps, context, transport, step, body, recovery]: Parameters<typeof cataloguePreconditions>
): Promise<Precondition> {
  const pk = String(body.model_id)
  // TODO(#1339): an item deleted after this read leaves the note on nothing.
  const item = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    { kind: 'get_stock', step: 'before_note', pk },
    () => transport.readSupported(context.plan, 'create_stock', pk),
    recovery,
  )
  try {
    const held = item?.status === 200 && responsePk(responseObject(item.bytes).pk) === pk
    return held ? { state: 'expected' } : UNAVAILABLE
  } catch {
    return UNAVAILABLE
  }
}

/** Whether InvenTree would take this company part, from its Part's or company's own detail. */
function companyPartFinding(kind: CompanyPartKind, read: ReadOperation, bytes: Buffer) {
  if (read.kind === 'get_part') {
    return partPurchaseableFinding(responseObject(bytes))
  }
  const { mapping } = decodeInventoryObservation({ model: 'company', pk: read.pk }, bytes)
  return mapping?.kind === 'company'
    ? companyRoleFinding(mapping, COMPANY_PART_ROLES[kind])
    : 'unknown'
}

/** What the plan says of the Part an effect makes, or that a stock line goes on. */
interface PlannedPart {
  /** A new Part's spec, naming the records its drafts became. */
  spec?: InventoryPartSpecDto
  /** What InvenTree must show of a Part this source made before stock goes on it. */
  stocked?: { name: string; tags: string[]; category: string | null }
}

/** Null while a new Part's draft has no usable record, so the create has nothing to name. */
async function plannedPart(
  { pool, runId, plan }: SupportedJournalContext,
  step: EffectStep,
  body: SupportedCreateBody,
): Promise<PlannedPart | null> {
  const states = planDrafts(plan).length ? await supportedStates(pool, runId, plan) : []
  if ('kind' in step) {
    const binding = plan.parts.find((part) => part.subjectId === step.partSubjectId)
    if (step.kind !== 'create_part' || !binding) {
      return {}
    }
    const spec = plannedPartSpec(plan, binding, usablePks(states))
    return spec && { spec }
  }
  const binding = plan.parts.find(
    (part) =>
      part.prior?.pk === body.part ||
      logicalEffectKey(part.subjectId, 'create_part') === step.partOperationKey,
  )
  if (!binding) {
    return {}
  }
  const { name, tags } = binding.spec
  // Only the category's identity is compared, so a category changed since still names it.
  const category = plannedCategoryPk(plan, binding, attributedCreatePks(states))
  return { stocked: { name, tags, category } }
}

function catalogueReads(
  part: PlannedPart,
  body: SupportedCreateBody,
  kind: ReturnType<typeof effectStepKind>,
): PreconditionRead[] {
  const reads: PreconditionRead[] = []
  if (part.spec) {
    for (const reference of partSpecReferences(part.spec)) {
      const read = { kind: readKind(reference.model), pk: reference.pk }
      if (!reads.some((existing) => existing.kind === read.kind && existing.pk === read.pk)) {
        reads.push(read)
      }
    }
    return reads
  }
  if (kind === 'create_stock') {
    reads.push({ kind: 'get_tagged_part', pk: body.part as string })
    if (body.location !== null) {
      reads.push({ kind: 'get_location', pk: body.location as string })
    }
    return reads
  }
  // The records this run made are read last, so as little as possible can happen before the create.
  // TODO(#1339): a parameter whose Part goes after this read is stored on no Part.
  if (kind === 'parameter') {
    reads.push({ kind: 'get_parameter_template', pk: body.template as string })
    reads.push({ kind: 'get_part', pk: body.model_id as string })
    return reads
  }
  if (kind === 'create_location') {
    // The parent must still exist on the bound target; a new company needs no catalogue read.
    if (body.parent !== null) {
      reads.push({ kind: 'get_location', pk: body.parent as string })
    }
    return reads
  }
  if (kind === 'create_category' && body.parent !== undefined) {
    reads.push({ kind: 'get_category', pk: body.parent as string })
  }
  if (kind === 'create_category_link') {
    reads.push({ kind: 'get_category', pk: body.category as string })
    reads.push({ kind: 'get_parameter_template', pk: body.template as string })
  }
  if (kind === 'create_company' || isCatalogueCreateKind(kind)) {
    return reads
  }
  reads.push({ kind: 'get_company', pk: (body.manufacturer ?? body.supplier) as string })
  reads.push({ kind: 'get_part', pk: body.part as string })
  // Deleting the Part deletes this too, so finding it says both are still there.
  if (body.manufacturer_part) {
    reads.push({ kind: 'manufacturer', pk: body.manufacturer_part as string })
  }
  return reads
}

/** The role a company needs for each kind of company part of a new Part. */
const COMPANY_ROLES: Partial<Record<string, CompanyPartRole>> = {
  manufacturer: 'manufacturer',
  supplier: 'supplier',
}
const COMPANY_PART_ROLES: Record<CompanyPartKind, CompanyPartRole> = {
  add_manufacturer_part: 'manufacturer',
  add_supplier_part: 'supplier',
}

function mappingAllowsCreate(
  kind: ReturnType<typeof effectStepKind>,
  read: PreconditionRead,
  bytes: Buffer,
  plan: EffectsPlan,
  part: PlannedPart,
  body: SupportedCreateBody,
  mappings: CaptureObservationDto[],
) {
  // Its name and category aren't compared: the run made this Part, whatever it is called now.
  if (read.kind === 'get_part') {
    return true
  }
  if (read.kind === 'manufacturer') {
    return responsePk(responseObject(bytes).part) === body.part
  }
  const model = read.kind.slice(4) as InventoryModelDto
  if (kind === 'parameter') {
    const observed = decodeInventoryObservation({ model: 'parameter_template', pk: read.pk }, bytes)
    return (
      observed.mapping?.kind === 'parameter_template' &&
      observed.mapping.enabled &&
      (observed.mapping.model_type === null || observed.mapping.model_type === 'part.part')
    )
  }
  const role = COMPANY_ROLES[kind]
  if (role) {
    const { mapping } = decodeInventoryObservation({ model: 'company', pk: read.pk }, bytes)
    return mapping?.kind === 'company' && mapping[role]
  }
  if (kind === 'create_stock' && read.kind === 'get_tagged_part') {
    const { stocked } = part
    if (!stocked) {
      return true
    }
    const identity = decodeInventoryObservation(
      { model: 'part', pk: read.pk, includeTags: true },
      bytes,
    )
    return (
      identity.label === stocked.name &&
      // Null here is a drafted category with no record yet, not a Part that needs none.
      stocked.category !== null &&
      partIdentitySatisfies(identity.partIdentity, {
        category_id: stocked.category,
        tags: stocked.tags,
      })
    )
  }
  if (part.spec) {
    const references = partSpecReferences(part.spec).filter(
      (reference) => reference.pk === read.pk && reference.model === model,
    )
    const { label, mapping } = decodeInventoryObservation({ model, pk: read.pk }, bytes)
    for (const reference of references) {
      mappings.push({
        id: reference.observation_id,
        model,
        pk: read.pk,
        target_context_id: plan.contextId,
        observed_at: 'retained-request',
        label,
        ...(mapping ? { mapping } : {}),
      })
    }
  }
  return true
}

async function knownPartAttachmentsMatch(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  body: SupportedCreateBody,
  recovery: SupportedRecovery | undefined,
) {
  const checked = new Set<string>()
  for (const transfer of context.plan.partAttachments.filter(
    (transfer) => transfer.prior !== null && transfer.part === body.part,
  )) {
    const prior = transfer.prior!
    // Each stock operation journals one verification of an original upload, even when
    // independent Capture subjects selected different copies of the same file.
    const key = JSON.stringify([
      prior.runId,
      prior.intentId,
      prior.operationKey,
      prior.pk,
      prior.artifactKey,
      transfer.part,
      transfer.version.blobDigest,
      transfer.version.mediaType,
      transfer.version.byteSize,
    ])
    if (checked.has(key)) {
      continue
    }
    checked.add(key)
    const verified = await verifyPartAttachment({
      transfer,
      partPk: body.part as string,
      remotePk: prior.pk,
      artifactKey: prior.artifactKey,
      comment: await priorTransferComment(context.pool, prior),
      request: (_requestKind, spec, send, max) =>
        performSupportedRequest(
          deps,
          context,
          step,
          'read',
          {
            ...(spec as Record<string, unknown>),
            originalRunId: prior.runId,
            originalIntentId: prior.intentId,
          },
          send,
          recovery,
          max,
        ),
      metadata: (pk) => transport.readPartAttachmentMetadata(context.plan, pk),
      file: (input) => transport.readPartAttachmentFile(context.plan, input),
    })
    if (verified?.outcome !== 'matches') {
      return false
    }
  }
  return true
}
