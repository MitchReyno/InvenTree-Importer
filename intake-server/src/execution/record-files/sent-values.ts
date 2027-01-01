import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { OPERATION_KEY_SUFFIX } from '#/execution/effects/catalogue-plan.ts'
import { companyCreateKey, type PlanBeforeFiles } from '#/execution/effects/effects-plan.ts'
import { orderCreateKey, orderLotOf } from '#/execution/effects/order-steps.ts'
import type { OrderLot } from '#/execution/effects/purchase-order-plan.ts'
import { STOCK_DETAIL_FIELDS } from '#/execution/effects/stock-line-details.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import type { PlanStep } from './targets.ts'

/** A record a value names: its ID, or the step that was to make it. */
export type NamedRecord = { model: string } & ({ pk: string } | { operationKey: string })

export type SentValue =
  | string
  | readonly string[]
  | { record: NamedRecord }
  | { file: Pick<MediaPlanEvidence, 'versionId' | 'blobDigest' | 'byteSize' | 'mediaType'> }

export interface SentValues {
  sent: Record<string, SentValue>
  /** What InvenTree held before, as the operator was shown it; null for nothing. */
  replaced?: Record<string, string | null>
}

/** The model each input that names a record is of. */
const REFERENCES: Readonly<Record<string, string>> = {
  category: 'category',
  template: 'parameter_template',
  manufacturer: 'company',
  supplier: 'company',
  manufacturer_part: 'manufacturer_part',
}

const ORDER_FIELDS = [
  'supplier_reference',
  'description',
  'creation_date',
  'order_currency',
] as const
const LINE_FIELDS = ['reference', 'quantity', 'purchase_price', 'purchase_price_currency'] as const
/** The inputs a file repeats as they were sent. Every other input is the app's own bookkeeping. */
const PLAIN = ['name', 'description', 'data', 'MPN', 'SKU', 'barcode', 'comment'] as const

function fileOf(plan: PlanBeforeFiles, versionId: string | undefined) {
  const version = plan.evidence.find((item) => item.versionId === versionId)
  if (!version) {
    throw new Error('record_file_evidence_missing')
  }
  return { file: version }
}

function references(input: Record<string, string>) {
  return Object.entries(REFERENCES).flatMap(([field, model]): [string, SentValue][] => {
    const operationKey = input[`${field}${OPERATION_KEY_SUFFIX}`]
    if (operationKey) {
      return [[field, { record: { model, operationKey } }]]
    }
    return input[field] ? [[field, { record: { model, pk: input[field] } }]] : []
  })
}

function stockLine(plan: PlanBeforeFiles, operationKey: string) {
  const line = plan.operations.find((item) => item.operationKey === operationKey)
  if (!line) {
    throw new Error('record_file_stock_line_missing')
  }
  return line
}

/** The supplier part a lot is bought as on its order, if it is. */
function supplierPartOf(lot: OrderLot | undefined): Record<string, SentValue> {
  const part = lot?.supplierPart
  return part ? { supplier_part: { record: { model: 'supplier_part', ...part } } } : {}
}

function sentStock(plan: PlanBeforeFiles, step: PlanStep): Record<string, SentValue> {
  const { part, partOperationKey, location, locationOperationKey, quantity, details } = stockLine(
    plan,
    step.operationKey,
  )

  const named = (model: string, pk: string | null, key: string | null | undefined) =>
    pk !== null
      ? { record: { model, pk } }
      : key
        ? { record: { model, operationKey: key } }
        : undefined

  const placed = named('location', location, locationOperationKey)
  const onOrder = orderLotOf(plan, step.operationKey)
  const order =
    onOrder && named('purchase_order', plan.purchaseOrder!.prior?.pk ?? null, orderCreateKey(plan))
  return {
    part: named('part', part, partOperationKey)!,
    ...(placed ? { location: placed } : {}),
    quantity,
    ...(order ? { purchase_order: order } : {}),
    ...supplierPartOf(onOrder),
    ...Object.fromEntries(
      STOCK_DETAIL_FIELDS.flatMap((field) => {
        const value = details?.[field]
        return value === undefined ? [] : [[field, value]]
      }),
    ),
  }
}

/** What a step sends, from the approved plan alone. */
export function sentValues(plan: PlanBeforeFiles, step: PlanStep): SentValues {
  const { kind, operationKey, partSubjectId, input } = step

  const given = (fields: readonly string[]) =>
    Object.fromEntries(fields.flatMap((field) => (input[field] ? [[field, input[field]]] : [])))

  const plain = given(PLAIN)
  switch (kind) {
    case 'create_stock':
      return { sent: sentStock(plan, step) }
    case 'stock_tags':
      return { sent: { tags: stockLine(plan, partSubjectId).tags } }
    case 'stock_note': {
      const text = stockLine(plan, partSubjectId).details.notes
      if (!text) {
        throw new Error('record_file_note_missing')
      }
      // The step sends this as HTML, of which it holds only the digest.
      return { sent: { title: input.title, text } }
    }
    case 'stock_attachment': {
      const attached = plan.attachments.find(
        (item) => stockAttachmentKey(item.artifactKey) === operationKey,
      )
      return { sent: { photo: fileOf(plan, attached?.versionId) } }
    }
    case 'create_order':
      return { sent: { ...Object.fromEntries(references(input)), ...given(ORDER_FIELDS) } }
    case 'order_note':
      // Sent as HTML too.
      return { sent: { title: input.title, text: plan.purchaseOrder!.create!.note! } }
    case 'create_order_line':
      return {
        sent: { ...supplierPartOf(orderLotOf(plan, partSubjectId)), ...given(LINE_FIELDS) },
      }
    case 'issue_order':
    case 'complete_order':
      return { sent: {} }
    case 'part_image':
      return { sent: { image: fileOf(plan, input.version_id) } }
    case 'part_attachment':
    case 'datasheet_fill':
    case 'manufacturer_datasheet':
      return { sent: { ...plain, ...file(plan, input) } }
    case 'create_part': {
      const tags = plan.parts.find((item) => item.subjectId === partSubjectId)?.spec.tags ?? []
      return {
        sent: {
          ...plain,
          ...Object.fromEntries(references(input)),
          // The create always sends its tags; none is nothing anyone gave.
          ...(tags.length ? { tags } : {}),
        },
      }
    }
    case 'create_company': {
      const logo = plan.companies?.find(({ draftId }) => companyCreateKey(draftId) === operationKey)
        ?.spec.logo
      return {
        sent: {
          ...plain,
          roles: input.is_manufacturer === 'true' ? ['supplier', 'manufacturer'] : ['supplier'],
          ...(logo ? { logo: { file: logo } } : {}),
        },
      }
    }
    case 'create_manufacturer':
      return { sent: { ...plain, roles: ['manufacturer'] } }
    case 'parameter_change':
      return {
        sent: { ...Object.fromEntries(references(input)), ...plain },
        replaced: { data: input.expected ?? null },
      }
    case 'parameter_fill':
      return {
        sent: { ...Object.fromEntries(references(input)), ...plain },
        replaced: { data: input.mode === 'update' ? '' : null },
      }
    case 'parameter':
    case 'manufacturer':
    case 'supplier':
    case 'add_manufacturer_part':
    case 'add_supplier_part':
    case 'link_stock_barcode':
    case 'create_category':
    case 'create_template':
    case 'create_category_link':
    case 'create_location':
      return { sent: { ...Object.fromEntries(references(input)), ...plain } }
  }
}

function file(plan: PlanBeforeFiles, input: Record<string, string>) {
  return { file: fileOf(plan, input.version_id) }
}
