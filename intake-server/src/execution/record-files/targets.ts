import { DecodeError } from '@invimport/contracts/json'
import {
  CATALOGUE_CREATES,
  partDraftIds,
  referencesOf,
  type CatalogueTarget,
} from '#/execution/effects/catalogue-plan.ts'
import { logicalEffectKey } from '#/execution/effects/effects-keys.ts'
import type { EffectKind, PlanBeforeFiles } from '#/execution/effects/effects-plan.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { manufacturerDatasheetKey } from '#/execution/effects/manufacturer-datasheets.ts'
import { orderCreateKey } from '#/execution/effects/order-steps.ts'
import { gapsFillKey, partImageKey } from '#/execution/effects/stage-effects-scope.ts'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import type { RecordFileModel } from './model.ts'

/** A step of a plan: an effect, or a stock line as its create. */
export interface PlanStep {
  operationKey: string
  partSubjectId: string
  kind: EffectKind | 'create_stock'
  dependencies: readonly string[]
  input: Record<string, string>
}

/** Every step, stock lines last. A line waits for its new Part and location. */
export function planSteps(plan: PlanBeforeFiles): PlanStep[] {
  return [
    ...plan.effects,
    ...plan.operations.map((line): PlanStep => ({
      operationKey: line.operationKey,
      partSubjectId: line.operationKey,
      kind: 'create_stock',
      dependencies: [line.partOperationKey, line.locationOperationKey].filter(
        (key): key is string => typeof key === 'string',
      ),
      input: {},
    })),
  ]
}

type Owner = 'itself' | 'its_part' | 'its_stock_item' | 'its_manufacturer_part' | 'its_order'

/**
 * The record each kind of step writes to, whose file it is told in. InvenTree takes no attachment
 * on a category, template, link or location: the records that use one name it instead.
 */
const RECORDS: Readonly<
  Record<EffectKind | 'create_stock', { model: RecordFileModel; owner: Owner } | null>
> = {
  create_part: { model: 'part', owner: 'itself' },
  parameter: { model: 'part', owner: 'its_part' },
  parameter_fill: { model: 'part', owner: 'its_part' },
  parameter_change: { model: 'part', owner: 'its_part' },
  part_image: { model: 'part', owner: 'its_part' },
  part_attachment: { model: 'part', owner: 'its_part' },
  datasheet_fill: { model: 'part', owner: 'its_part' },
  manufacturer: { model: 'manufacturerpart', owner: 'itself' },
  add_manufacturer_part: { model: 'manufacturerpart', owner: 'itself' },
  manufacturer_datasheet: { model: 'manufacturerpart', owner: 'its_manufacturer_part' },
  supplier: { model: 'supplierpart', owner: 'itself' },
  add_supplier_part: { model: 'supplierpart', owner: 'itself' },
  create_stock: { model: 'stockitem', owner: 'itself' },
  link_stock_barcode: { model: 'stockitem', owner: 'its_stock_item' },
  stock_tags: { model: 'stockitem', owner: 'its_stock_item' },
  stock_note: { model: 'stockitem', owner: 'its_stock_item' },
  stock_attachment: { model: 'stockitem', owner: 'its_stock_item' },
  create_company: { model: 'company', owner: 'itself' },
  create_manufacturer: { model: 'company', owner: 'itself' },
  // InvenTree takes no attachment on an order's line, so the order's file tells of it.
  create_order: { model: 'purchaseorder', owner: 'its_order' },
  order_note: { model: 'purchaseorder', owner: 'its_order' },
  create_order_line: { model: 'purchaseorder', owner: 'its_order' },
  issue_order: { model: 'purchaseorder', owner: 'its_order' },
  complete_order: { model: 'purchaseorder', owner: 'its_order' },
  create_category: null,
  create_template: null,
  create_category_link: null,
  create_location: null,
}

function target(pk: string | null, operationKey: string | null): CatalogueTarget {
  if (pk !== null) {
    return { pk }
  }
  if (operationKey === null) {
    throw new DecodeError('record_file_target_missing')
  }
  return { operationKey }
}

/** The Part a step is about, or null for a stock line's own steps, a company or a location. */
function partOf(plan: PlanBeforeFiles, step: PlanStep): CatalogueTarget | null {
  const { operationKey, partSubjectId } = step
  const change = plan.existingPartChanges.find(
    (item) => existingPartChangeKey(item) === operationKey,
  )
  const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === operationKey)
  if (change || fill) {
    return target((change ?? fill)!.part, null)
  }
  const placed =
    plan.partImages?.find((item) => partImageKey(item) === operationKey) ??
    plan.partAttachments.find((item) => partTransferKey(item) === operationKey)
  if (placed) {
    return target(placed.part, placed.partOperationKey)
  }
  const createKey = logicalEffectKey(partSubjectId, 'create_part')
  const datasheet = datasheetOf(plan, step)
  if (datasheet) {
    return target(datasheet.part, createKey)
  }
  const made = plan.parts.find((item) => item.subjectId === partSubjectId)
  return made ? target(made.prior?.pk ?? null, createKey) : null
}

function datasheetOf(plan: PlanBeforeFiles, step: PlanStep) {
  return plan.manufacturerDatasheets.find(
    (item) => manufacturerDatasheetKey(item) === step.operationKey,
  )
}

export interface RecordTarget {
  model: RecordFileModel
  record: CatalogueTarget
}

/** The record whose file tells of a step, or null for one InvenTree takes no attachment on. */
export function recordTarget(plan: PlanBeforeFiles, step: PlanStep): RecordTarget | null {
  const rule = RECORDS[step.kind]
  if (!rule) {
    return null
  }
  const { model, owner } = rule
  if (owner === 'itself') {
    return { model, record: { operationKey: step.operationKey } }
  }
  if (owner === 'its_stock_item') {
    return { model, record: { operationKey: step.partSubjectId } }
  }
  if (owner === 'its_order') {
    return { model, record: target(plan.purchaseOrder?.prior?.pk ?? null, orderCreateKey(plan)) }
  }
  const record =
    owner === 'its_part' ? partOf(plan, step) : (datasheetOf(plan, step)?.manufacturerPart ?? null)
  if (!record) {
    throw new DecodeError('record_file_target_missing')
  }
  return { model, record }
}

export function targetKey({ model, record }: RecordTarget) {
  return 'pk' in record ? `${model}:${record.pk}` : `${model}:step:${record.operationKey}`
}

export interface RecordSteps extends RecordTarget {
  steps: PlanStep[]
}

/** Every record a plan may write to, with its own steps in the plan's order. */
export function recordFileTargets(plan: PlanBeforeFiles): RecordSteps[] {
  const records = new Map<string, RecordSteps>()
  for (const step of planSteps(plan)) {
    const found = recordTarget(plan, step)
    if (!found) {
      continue
    }
    const key = targetKey(found)
    const held = records.get(key)
    if (held) {
      held.steps.push(step)
    } else {
      records.set(key, { ...found, steps: [step] })
    }
  }
  return [...records.values()]
}

/** How many records of each kind a plan may write to, for the preview. */
export function recordFileCounts(plan: PlanBeforeFiles) {
  const counts: Partial<Record<RecordFileModel, number>> = {}
  for (const { model } of recordFileTargets(plan)) {
    counts[model] = (counts[model] ?? 0) + 1
  }
  return counts
}

const same = (left: CatalogueTarget | null, pk: string | null, key: string | null) =>
  left !== null && ('pk' in left ? left.pk === pk : left.operationKey === key)

/** The lots that use what a step made or changed: a lot is its stock line. */
export function lotsOfStep(plan: PlanBeforeFiles, step: PlanStep): string[] {
  const { kind, partSubjectId, operationKey } = step
  const rule = RECORDS[kind]
  if (rule?.model === 'stockitem') {
    return [partSubjectId]
  }
  if (rule?.model === 'purchaseorder') {
    return kind === 'create_order_line'
      ? [partSubjectId]
      : plan.purchaseOrder!.lots.map((lot) => lot.stockOperationKey)
  }
  const supplier = plan.companies?.find((item) => item.draftId === partSubjectId)
  // All the batch's lots came from its own new supplier.
  if (kind === 'create_company' && !supplier?.onlyForParts) {
    return plan.operations.map((line) => line.operationKey)
  }
  if (kind === 'create_manufacturer' || kind === 'create_company') {
    const users = plan.effects.filter((item) => item.dependencies.includes(operationKey))
    return linesOf(plan, (line) =>
      users.some((user) => same(partOf(plan, user), line.part, line.partOperationKey)),
    )
  }
  const part = partOf(plan, step)
  return linesOf(plan, (line) => same(part, line.part, line.partOperationKey))
}

function linesOf(
  plan: PlanBeforeFiles,
  uses: (line: PlanBeforeFiles['operations'][number]) => boolean,
) {
  return plan.operations.filter(uses).map((line) => line.operationKey)
}

/** The categories, templates, links and locations made for these steps, and those made for them. */
export function createdFor(plan: PlanBeforeFiles, steps: readonly PlanStep[]): PlanStep[] {
  const all = planSteps(plan)
  const found = new Set<string>()
  const waiting = steps.flatMap((step) => step.dependencies)
  for (let key = waiting.pop(); key !== undefined; key = waiting.pop()) {
    const step = all.find((item) => item.operationKey === key)
    if (step && RECORDS[step.kind] === null && !found.has(key)) {
      found.add(key)
      waiting.push(...step.dependencies)
    }
  }
  return all.filter((step) => found.has(step.operationKey))
}

/** A record with no file of its own that an earlier round made. */
export interface EarlierRecord {
  kind: EffectKind
  pk: string
  name?: string
  runId: string
}

/**
 * The categories, templates, links and locations these steps use that an earlier round made. That
 * round may have made nothing in them, so no file of it would name them.
 */
export function createdEarlierFor(
  plan: PlanBeforeFiles,
  steps: readonly PlanStep[],
): EarlierRecord[] {
  const places = new Set(
    plan.operations
      .filter((line) => steps.some((step) => step.operationKey === line.operationKey))
      .map((line) => line.location),
  )
  const locations = (plan.locations ?? []).flatMap(({ prior, spec: { name } }): EarlierRecord[] =>
    prior && places.has(prior.pk)
      ? [{ kind: 'create_location', pk: prior.pk, name, runId: prior.runId }]
      : [],
  )

  const made = new Set(
    steps.flatMap(({ kind, partSubjectId }) => (kind === 'create_part' ? partSubjectId : [])),
  )
  const wanted = plan.parts.filter((part) => made.has(part.subjectId)).flatMap(partDraftIds)
  const drafts = new Set(wanted)
  for (let id = wanted.pop(); id !== undefined; id = wanted.pop()) {
    const draft = plan.catalogue.find((item) => item.draftId === id)
    for (const reference of draft && !draft.prior ? referencesOf(draft) : []) {
      if ('draftId' in reference && !drafts.has(reference.draftId)) {
        drafts.add(reference.draftId)
        wanted.push(reference.draftId)
      }
    }
  }
  const catalogue = plan.catalogue.flatMap((draft): EarlierRecord[] => {
    const kind = CATALOGUE_CREATES[draft.kind]
    if (!draft.prior || !drafts.has(draft.draftId) || RECORDS[kind]) {
      return []
    }
    const name = 'name' in draft.spec ? { name: draft.spec.name } : {}
    return [{ kind, pk: draft.prior.pk, ...name, runId: draft.prior.runId }]
  })
  return [...catalogue, ...locations]
}
