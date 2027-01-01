import {
  type CaptureSnapshotDto,
  type ManualRunDto,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import { companyPartNumber, inputName, quoted, written } from './catalogue-results'
import { isMakerFile } from './existing-part-results'

type Effect = SupportedEffectResultDto
type Effects = readonly Effect[]

/** A record a write may have made in InvenTree that nothing names, and how the operator finds it. */
export interface LostRecord {
  noun: string
  /** What to look for, such as `the category “Memory”`. */
  look: string
  /** InvenTree's own list that gives its ID, for a record with no page that shows one. */
  listPath: string | null
}

type Model =
  | 'part'
  | 'stock_item'
  | 'location'
  | 'company'
  | 'category'
  | 'template'
  | 'category_link'
  | 'parameter'
  | 'manufacturer_part'
  | 'supplier_part'
  | 'attachment'
  | 'note'
  | 'purchase_order'
  | 'order_line'

const MODELS: Record<Effect['kind'], Model | null> = {
  create_part: 'part',
  create_stock: 'stock_item',
  create_location: 'location',
  create_company: 'company',
  create_manufacturer: 'company',
  create_category: 'category',
  create_template: 'template',
  create_category_link: 'category_link',
  parameter: 'parameter',
  parameter_fill: 'parameter',
  manufacturer: 'manufacturer_part',
  supplier: 'supplier_part',
  add_manufacturer_part: 'manufacturer_part',
  add_supplier_part: 'supplier_part',
  part_attachment: 'attachment',
  datasheet_fill: 'attachment',
  stock_attachment: 'attachment',
  stock_note: 'note',
  create_order: 'purchase_order',
  order_note: 'note',
  create_order_line: 'order_line',
  manufacturer_datasheet: 'attachment',
  // These change a record they name, so none is ever lost.
  parameter_change: null,
  part_image: null,
  link_stock_barcode: null,
  stock_tags: null,
  issue_order: null,
  complete_order: null,
}

const NOUNS: Record<Model, string> = {
  part: 'Part',
  stock_item: 'stock item',
  location: 'location',
  company: 'company',
  category: 'category',
  template: 'parameter template',
  category_link: 'template link',
  parameter: 'parameter',
  manufacturer_part: 'manufacturer part',
  supplier_part: 'supplier part',
  attachment: 'attachment',
  note: 'note',
  purchase_order: 'purchase order',
  order_line: 'order line',
}

/** The words before the ID in a link to each record: InvenTree 1.5.0's pages, or its API's lists. */
const LINKS: Record<Model, readonly string[]> = {
  part: ['part'],
  stock_item: ['item'],
  location: ['location'],
  company: ['company', 'manufacturer', 'supplier'],
  category: ['category'],
  template: ['template'],
  category_link: ['parameters'],
  parameter: ['parameter'],
  manufacturer_part: ['manufacturer-part'],
  supplier_part: ['supplier-part'],
  attachment: ['attachment'],
  note: ['note'],
  purchase_order: ['purchase-order', 'po'],
  order_line: ['po-line'],
}

/** The Part an effect writes to, by its InvenTree ID when the run knows it. */
function partOf(effect: Effect, run: ManualRunDto) {
  const upload = run.part_attachments?.find(
    (item) => item.artifact_key === effect.inputs.artifact_key,
  )
  const output = run.part_outputs?.find((item) => item.part_subject_id === effect.part_subject_id)
  const pk = effect.inputs.part ?? upload?.part_id ?? output?.remote_pks[0]
  const label = output?.label ?? upload?.part_label
  const unnamed = pk ? `Part #${pk}` : 'the Part it is for'
  return { pk, text: label ? `Part “${label}”${pk ? ` (#${pk})` : ''}` : unnamed }
}

const stockLine = (effect: Effect, run: ManualRunDto) =>
  run.operations.find((item) => item.operation_key === effect.operation_key)

/** A stock line's item, as its plan names it. InvenTree gives a line with no location its Part's. */
export function stockSought(line: ManualRunDto['operations'][number] | undefined) {
  if (line?.unplaced) {
    return `a stock item of ${line.part_label ?? 'its Part'} in the Part’s default location, or with none`
  }
  return line?.part_label && line.location_label
    ? `a stock item of ${line.part_label} in ${line.location_label}`
    : 'a stock item of its Part in its location'
}

function parameterSought(
  effect: Effect,
  run: ManualRunDto,
  named: Effects,
  batch: CaptureSnapshotDto,
) {
  const template = inputName('template', effect, named, batch)
  return `the ${template ? `parameter “${template}”` : 'parameter'} with the value “${effect.inputs.data}” on ${partOf(effect, run).text}`
}

/** The purchase order an effect writes to, by its InvenTree ID when the run knows it. */
function orderOf({ inputs }: Effect, run: ManualRunDto) {
  const made = run.supported_effects?.find(
    ({ operation_key: key }) => key === inputs.order_operation_key,
  )
  return inputs.order ?? made?.remote_pks[0]
}

function orderText(effect: Effect, run: ManualRunDto) {
  const pk = orderOf(effect, run)
  return pk ? `purchase order #${pk}` : 'the purchase order'
}

const itemOf = (effect: Effect) =>
  effect.stock_item ? `stock item #${effect.stock_item}` : 'its stock item'

/** The manufacturer part a file goes on, by its InvenTree ID when the run knows it. */
function makerPartOf(effect: Effect, run: ManualRunDto) {
  const { manufacturer_part: held, manufacturer_part_operation_key: key } = effect.inputs
  const made = run.supported_effects?.find((item) => item.operation_key === key)
  return { made, pk: held ?? made?.remote_pks[0] }
}

function makerFileSought(
  effect: Effect,
  run: ManualRunDto,
  named: Effects,
  batch: CaptureSnapshotDto,
) {
  const { made, pk } = makerPartOf(effect, run)
  const name = made && written(made, named, batch)
  const part = `the manufacturer part${name ? ` “${name}”` : ''}${pk ? ` #${pk}` : ''}`
  // Each of these files is named by its own step.
  return `a file whose name starts with “bench-${effect.operation_key}” on ${part}`
}

function attachmentSought(effect: Effect, run: ManualRunDto) {
  const file = effect.inputs.artifact_key ?? effect.inputs.artifact
  const on = effect.kind === 'stock_attachment' ? itemOf(effect) : partOf(effect, run).text
  return `a file whose name starts with “bench-${file}” on ${on}`
}

function sought(
  effect: Effect,
  model: Model,
  run: ManualRunDto,
  named: Effects,
  batch: CaptureSnapshotDto,
) {
  switch (model) {
    case 'stock_item': {
      const line = stockLine(effect, run)
      return `${stockSought(line)}${line ? `, quantity ${line.quantity}` : ''}`
    }
    case 'parameter':
      return parameterSought(effect, run, named, batch)
    case 'manufacturer_part':
      return `the manufacturer part “${effect.inputs.MPN}” of ${partOf(effect, run).text}`
    case 'supplier_part':
      return `the supplier part “${companyPartNumber(effect)}” of ${partOf(effect, run).text}`
    case 'attachment':
      return isMakerFile(effect)
        ? makerFileSought(effect, run, named, batch)
        : attachmentSought(effect, run)
    case 'note':
      return `the note “${effect.inputs.title}” on ${effect.kind === 'order_note' ? orderText(effect, run) : itemOf(effect)}`
    case 'purchase_order': {
      const number = effect.inputs.supplier_reference
      return `a purchase order${number ? ` with the supplier’s number “${number}”` : ''} described as “${effect.inputs.description}”`
    }
    case 'order_line':
      return `a line of ${effect.inputs.quantity} on ${orderText(effect, run)}`
    case 'template':
    case 'category':
    case 'category_link':
      return `the ${quoted(effect, named, batch)}`
    case 'part':
    case 'location':
    case 'company':
      return `the ${NOUNS[model]} “${effect.inputs.name}”`
  }
}

/** The ID of the category a template link joins, given by the plan or made in this round. */
function linkedCategory(effect: Effect, effects: Effects) {
  const made = effects.find((item) => item.operation_key === effect.inputs.category_operation_key)
  return effect.inputs.category ?? made?.remote_pks[0]
}

/** The records InvenTree lists by the record they are on. */
type OnParent = 'parameter' | 'attachment' | 'note'

const isOnParent = (model: Model): model is OnParent =>
  model === 'parameter' || model === 'attachment' || model === 'note'

/** The path of InvenTree's own list of the records of one kind on what an effect writes to. */
function listOnParent(effect: Effect, model: OnParent, run: ManualRunDto) {
  if (effect.kind === 'order_note') {
    const order = orderOf(effect, run)
    return order ? `api/${model}/?model_type=purchaseorder&model_id=${order}` : null
  }
  if (effect.stock_item) {
    return `api/${model}/?model_type=stockitem&model_id=${effect.stock_item}`
  }
  if (isMakerFile(effect)) {
    const { pk } = makerPartOf(effect, run)
    return pk ? `api/${model}/?model_type=manufacturerpart&model_id=${pk}` : null
  }
  const part = partOf(effect, run).pk
  return part ? `api/${model}/?model_type=part&model_id=${part}` : null
}

/** InvenTree has no page that shows the ID of these six, so its API's own list is where their IDs show. */
function listOf(effect: Effect, model: Model, run: ManualRunDto) {
  if (model === 'template') {
    return `api/parameter/template/?search=${encodeURIComponent(effect.inputs.name ?? '')}`
  }
  if (model === 'category_link') {
    const category = linkedCategory(effect, run.supported_effects ?? [])
    return category ? `api/part/category/parameters/?category=${category}` : null
  }
  if (model === 'order_line') {
    const order = orderOf(effect, run)
    return order ? `api/order/po-line/?order=${order}` : null
  }
  return isOnParent(model) ? listOnParent(effect, model, run) : null
}

/** What to look for when a write may have made a record that nothing names. `named` is as in `effectTitle`. */
export function lostRecord(
  effect: Effect,
  run: ManualRunDto,
  batch: CaptureSnapshotDto,
  named: Effects,
): LostRecord | null {
  const model = MODELS[effect.kind]
  return (
    model && {
      noun: NOUNS[model],
      look: sought(effect, model, run, named, batch),
      listPath: listOf(effect, model, run),
    }
  )
}

const ID = /^#?([1-9]\d{0,18})$/

type TypedRecord = { pk: string } | { error: string }

/** The record the operator typed: its ID, or a link to it on this InvenTree. */
export function typedRecord(
  typed: string,
  kind: Effect['kind'],
  targetUrl: string | null,
): TypedRecord {
  const text = typed.trim()
  const id = ID.exec(text)?.[1]
  if (id) {
    return { pk: id }
  }
  const model = MODELS[kind]
  if (!URL.canParse(text) || !model) {
    return { error: 'Enter the ID, such as 42, or the record’s link.' }
  }
  const link = new URL(text)
  if (targetUrl && link.origin !== new URL(targetUrl).origin) {
    return { error: 'That link is to another address than this InvenTree. Enter the ID instead.' }
  }
  const words = link.pathname.split('/')
  const linked = words.find(
    (word, index) => LINKS[model].includes(words[index - 1]) && ID.test(word),
  )
  return linked
    ? { pk: linked }
    : { error: `That link isn’t to a ${NOUNS[model]}. Enter the ID instead.` }
}
