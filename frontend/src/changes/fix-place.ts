import type { CaptureSnapshotDto } from '@invimport/contracts'
import { batchHref, lotFocusHref } from '#/navigation/batch-route'
import { draftHref } from '#/records/catalogue-drafts'
import type { Place } from './promises'
import type { StepKind } from './round-words'

/** Whose record in Records holds what each kind writes. */
const RECORDS: Record<StepKind, 'draft' | 'part' | 'stock_item' | null> = {
  create_category: 'draft',
  create_template: 'draft',
  create_category_link: 'draft',
  create_manufacturer: 'draft',
  create_part: 'part',
  parameter: 'part',
  manufacturer: 'part',
  supplier: 'part',
  parameter_fill: 'part',
  parameter_change: 'part',
  add_manufacturer_part: 'part',
  add_supplier_part: 'part',
  create_stock: 'stock_item',
  stock_tags: 'stock_item',
  stock_note: 'stock_item',
  link_stock_barcode: null,
  create_location: null,
  create_company: null,
  part_attachment: null,
  datasheet_fill: null,
  // Its manufacturer part is a choice of the Part's record.
  manufacturer_datasheet: 'part',
  part_image: null,
  stock_attachment: null,
  create_order: null,
  order_note: null,
  create_order_line: 'stock_item',
  issue_order: null,
  complete_order: null,
}

/** What goes on a Part InvenTree has, which two of the batch's Parts can both be. */
const ON_EXISTING_PART: ReadonlySet<StepKind> = new Set([
  'parameter_fill',
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
  'manufacturer_datasheet',
])

/** The subject a step is set on in Records: of the lot's own Part, when it is on an existing one. */
export function subjectFor(
  { kind, part_subject_id: planned }: { kind: StepKind; part_subject_id?: string },
  lot: Pick<CaptureSnapshotDto['lots'][number], 'part_subject_id'> | undefined,
) {
  return ON_EXISTING_PART.has(kind) ? (lot?.part_subject_id ?? planned) : planned
}

interface Step {
  kind: StepKind
  /** The lot, Part or draft it is for, when that is known. */
  subject?: string
}

/**
 * The link to a step's `place`, for the lot given. Undefined for a draft retired since, and for a
 * place that needs a lot when there is none.
 */
export function placeHref(
  batch: CaptureSnapshotDto,
  place: Place,
  { kind, subject }: Step,
  lotId: string | undefined,
) {
  const record = (recordType: string, recordId: string | undefined) =>
    batchHref(batch.id, { tab: 'review', view: 'records', recordType, recordId })

  switch (place) {
    case 'Capture':
      return batchHref(batch.id, { tab: 'capture' })
    case 'Lots':
      return lotId && batchHref(batch.id, { tab: 'review', view: 'lots', lotId })
    case 'Processing › Images':
      return lotId && lotFocusHref(batch.id, 'images', lotId)
    case 'Records':
      switch (RECORDS[kind]) {
        case 'draft':
          return subject
            ? draftHref(batch, subject)
            : batchHref(batch.id, { tab: 'review', view: 'records' })
        case 'part':
          return record('part', subject)
        case 'stock_item':
          return record('stock_item', lotId)
        case null:
          return undefined
      }
  }
}
