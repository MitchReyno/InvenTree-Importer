import type { Pool } from 'pg'
import {
  logicalEffectKey,
  type EffectOperation,
  type EffectsPlan,
  type EffectsStockOperation,
} from './effects-plan.ts'
import { isRealServerVersion } from './effects-version.ts'
import { STOCK_NOTE_TITLE, noteHtml } from '#/inventory/note-html.ts'
import { sentDetails } from './stock-line-details.ts'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import { provenDeleted, supportedStates } from './effects-state.service.ts'
import { dependencyMet, recordUsable } from './state-rules.ts'
import { mappedPartSpec, type InventoryPartSpecDto } from '@invimport/contracts'
import { catalogueCreateBody, plannedPartSpec, resolvedInput, usablePks } from './catalogue-body.ts'
import { isCatalogueCreateKind, planDrafts } from './catalogue-plan.ts'
import type { EffectStep } from './effects-step.ts'
import { isCompanyPartKind } from './existing-part-changes.ts'
import { linkedStockBody, orderCreateBody, receivedStockBody } from './order-bodies.ts'
import { isReceivedLot, orderLotOf } from './order-steps.ts'
import { isOrderStepKind } from './purchase-order-plan.ts'

export type SupportedCreateBody = Record<string, string | string[] | null | boolean>

/**
 * The model type a parameter create names: `/3` sends the dotted label, which InvenTree 1.5.0
 * refuses; later ones send `part`, as `parameter_create.json` recorded, and reads back `part.part`.
 */
export function parameterModelType(plan: Pick<EffectsPlan, 'version'>) {
  return isRealServerVersion(plan.version) ? 'part' : 'part.part'
}

/** The Part a subject's later effects may be written to, or null while none is known or usable. */
export async function confirmedPartPk(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  subjectId: string,
) {
  const binding = plan.parts.find((part) => part.subjectId === subjectId)
  if (!binding) {
    throw new Error('part_binding_missing')
  }
  if (binding.prior) {
    const { pk } = binding.prior
    return (await provenDeleted(pool, runId)).has({ model: 'Part', pk }) ? null : pk
  }
  const states = await supportedStates(pool, runId, plan)
  const output = states.find(
    (state) => state.operationKey === logicalEffectKey(subjectId, 'create_part'),
  )
  return recordUsable(output) ? output.remotePks[0] : null
}

export async function supportedCreateBody(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  step: EffectStep,
): Promise<SupportedCreateBody | null> {
  if (!('kind' in step)) {
    const location = await stockLocation(pool, runId, plan, step)
    if (location === undefined) {
      return null
    }
    const body = await stockCreateBody(pool, runId, plan, step.part, step.partOperationKey, {
      ...step,
      location,
    })
    if (!body || !orderLotOf(plan, step.operationKey)) {
      return body
    }
    const made = usablePks(await supportedStates(pool, runId, plan))
    return isReceivedLot(plan, step.operationKey)
      ? receivedStockBody(plan, step, body, made)
      : linkedStockBody(plan, step, body, made)
  }
  if (isOrderStepKind(step.kind)) {
    return orderCreateBody(plan, step, usablePks(await supportedStates(pool, runId, plan)))
  }
  if (step.kind === 'create_location') {
    const binding = plan.locations!.find((item) => item.draftId === step.partSubjectId)!
    return {
      name: binding.spec.name,
      description: binding.spec.description,
      parent: binding.spec.parent,
    }
  }
  if (step.kind === 'create_company') {
    const binding = plan.companies!.find((item) => item.draftId === step.partSubjectId)!
    return {
      name: binding.spec.name,
      description: binding.spec.description,
      is_supplier: true,
      is_manufacturer: binding.spec.isManufacturer,
      // Sent as a file in the multipart create; confirmation needs a retained image in the output.
      ...(binding.spec.logo ? { image: true } : {}),
    }
  }
  if (isCatalogueCreateKind(step.kind)) {
    const created = usablePks(await supportedStates(pool, runId, plan))
    return catalogueCreateBody(plan, step.partSubjectId, created)
  }
  if (step.kind === 'create_part') {
    const binding = plan.parts.find((part) => part.subjectId === step.partSubjectId)!
    // A Part that names no draft has nothing to wait for.
    const states = mappedPartSpec(binding.spec) ? [] : await supportedStates(pool, runId, plan)
    return partCreateBody(plannedPartSpec(plan, binding, usablePks(states)))
  }
  if (step.kind === 'part_attachment') {
    const transfer = plan.partAttachments.find(
      (transfer) => partTransferKey(transfer) === step.operationKey,
    )!
    const part = transfer.part ?? (await confirmedPartPk(pool, runId, plan, step.partSubjectId))
    return part ? { ...step.input, model_type: 'part', model_id: part } : null
  }
  if (isCompanyPartKind(step.kind)) {
    // Its input holds the whole body; the Part is one InvenTree already has.
    return resolvedInput(step.input, usablePks(await supportedStates(pool, runId, plan)))
  }
  if (step.kind === 'stock_note') {
    return stockNoteBody(pool, runId, plan, step)
  }
  const part = await confirmedPartPk(pool, runId, plan, step.partSubjectId)
  if (!part) {
    return null
  }
  const input = planDrafts(plan).length
    ? resolvedInput(step.input, usablePks(await supportedStates(pool, runId, plan)))
    : step.input
  if (!input) {
    return null
  }
  if (step.kind === 'parameter') {
    return { ...input, model_type: parameterModelType(plan), model_id: part }
  }
  if (step.kind === 'supplier' && hasOwnManufacturer(step)) {
    return supplierCreateBody(pool, runId, plan, step.partSubjectId, { ...input, part })
  }
  return { ...input, part }
}

/** Whether a new Part's supplier part is of the manufacturer part made beside it. */
export function hasOwnManufacturer({ partSubjectId, dependencies }: EffectOperation) {
  return dependencies.includes(logicalEffectKey(partSubjectId, 'manufacturer'))
}

/** What a new Part is created with, once every record its spec names has a PK. */
export function partCreateBody(spec: InventoryPartSpecDto | null): SupportedCreateBody | null {
  return (
    spec && {
      name: spec.name,
      ...(spec.description === undefined ? {} : { description: spec.description }),
      category: spec.category.pk,
      tags: spec.tags,
      copy_category_parameters: false,
    }
  )
}

/** A stock line's note, on the item its create made; null while the step needs a usable record. */
async function stockNoteBody(pool: Pool, runId: string, plan: EffectsPlan, step: EffectOperation) {
  const states = await supportedStates(pool, runId, plan)
  const needs = step.dependencies.map((key) => states.find((item) => item.operationKey === key))
  return needs.every((need) => dependencyMet(step.kind, need))
    ? noteBody(plan, step, needs[0]!.remotePks[0])
    : null
}

/** What a note's create sends to InvenTree 1.7 (`note_create.json`). */
export function noteBody(plan: EffectsPlan, step: EffectOperation, item: string) {
  const line = plan.operations.find((operation) => operation.operationKey === step.partSubjectId)
  if (!line?.details?.notes) {
    throw new Error('stock_note_missing')
  }
  return {
    model_type: 'stockitem',
    model_id: item,
    title: STOCK_NOTE_TITLE,
    content: noteHtml(line.details.notes),
  }
}

async function stockCreateBody(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  part: string | null,
  partOperationKey: string | null,
  step: Pick<EffectsStockOperation, 'quantity' | 'location' | 'barcode' | 'details'>,
): Promise<SupportedCreateBody | null> {
  let resolved = part
  if (resolved === null) {
    const state = (await supportedStates(pool, runId, plan)).find(
      (item) => item.operationKey === partOperationKey,
    )
    if (state?.certainty === 'confirmed' && state.remotePks.length === 1) {
      resolved = state.remotePks[0]
    }
  }
  if (!resolved) {
    return null
  }
  // The key is linked in its own step after the create, so a real server's create sends none.
  return isRealServerVersion(plan.version)
    ? {
        part: resolved,
        quantity: step.quantity,
        location: step.location,
        ...sentDetails(step.details),
      }
    : { part: resolved, quantity: step.quantity, location: step.location, barcode: step.barcode }
}

async function supplierCreateBody(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  subjectId: string,
  body: SupportedCreateBody,
): Promise<SupportedCreateBody | null> {
  const manufacturer = (await supportedStates(pool, runId, plan)).find(
    (state) => state.operationKey === logicalEffectKey(subjectId, 'manufacturer'),
  )
  if (manufacturer?.certainty !== 'confirmed' || manufacturer.remotePks.length !== 1) {
    return null
  }
  return { ...body, manufacturer_part: manufacturer.remotePks[0] }
}

/** A new location's PK comes only from its confirmed single-PK create; `undefined` waits. */
async function stockLocation(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  step: { location: string | null; locationOperationKey?: string | null },
): Promise<string | null | undefined> {
  if (!step.locationOperationKey) {
    return step.location
  }
  const state = (await supportedStates(pool, runId, plan)).find(
    (item) => item.operationKey === step.locationOperationKey,
  )
  return state?.certainty === 'confirmed' && state.remotePks.length === 1
    ? state.remotePks[0]
    : undefined
}
