import {
  specReferenceLabel,
  type CaptureSnapshotDto,
  type CatalogueDraftKind,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import { DRAFT_KIND_LABELS, draftOf } from '#/records/catalogue-drafts'
import { addedCompanyPart, isMakerFile, isPartChange } from './existing-part-results'

type Effect = SupportedEffectResultDto
type Effects = readonly Effect[]

const CREATES: Partial<Record<Effect['kind'], CatalogueDraftKind>> = {
  create_category: 'category',
  create_template: 'parameter_template',
  create_category_link: 'category_parameter',
  create_manufacturer: 'manufacturer',
}

export const isCatalogueCreate = ({ kind }: Pick<Effect, 'kind'>) => CREATES[kind] !== undefined

/** The new record a catalogue create makes, in Review's words, such as `template link`. */
export function catalogueNoun({ kind }: Pick<Effect, 'kind'>) {
  const draft = CREATES[kind]
  return draft ? DRAFT_KIND_LABELS[draft] : null
}

/** The kind of record an input names, and the creates that make one. */
const RECORDS = {
  category: { model: 'category', creates: ['create_category'] },
  template: { model: 'parameter_template', creates: ['create_template'] },
  manufacturer: { model: 'company', creates: ['create_manufacturer', 'create_company'] },
  supplier: { model: 'company', creates: ['create_company', 'create_manufacturer'] },
} as const satisfies Record<string, { model: string; creates: readonly Effect['kind'][] }>

/**
 * A record an input names: made in this round, read into the batch, or made in another round.
 * `effects` are this round's, then the batch's other rounds'.
 */
export function inputName(
  input: keyof typeof RECORDS,
  effect: Effect,
  effects: Effects,
  batch: CaptureSnapshotDto,
): string | undefined {
  const key = effect.inputs[`${input}_operation_key`]
  if (key) {
    return effects.find((item) => item.operation_key === key)?.inputs.name
  }
  const pk = effect.inputs[input]
  const { model, creates } = RECORDS[input]
  // The latest read, since a record can be renamed in InvenTree and read again.
  const observed = batch.observations.findLast((item) => item.model === model && item.pk === pk)
  const made = effects.find(
    ({ kind, certainty, remote_pks: pks }) =>
      creates.some((create) => create === kind) && certainty === 'confirmed' && pks[0] === pk,
  )
  return observed?.label ?? made?.inputs.name
}

/** A record a link joins. The link's own draft names it when no round's result does. */
function sideName(
  side: 'category' | 'template',
  link: Effect,
  effects: Effects,
  batch: CaptureSnapshotDto,
) {
  const name = inputName(side, link, effects, batch)
  if (name || link.inputs[`${side}_operation_key`]) {
    return name ?? `a new ${side}`
  }
  const draft = draftOf(batch, link.part_subject_id)
  const label = draft?.kind === 'category_parameter' && specReferenceLabel(batch, draft.value[side])
  return label ? label.replace(/ \(new\)$/, '') : `${side} #${link.inputs[side]}`
}

/** What a catalogue create's record is called, as it was sent rather than as its draft is now. */
function recordName(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  return effect.kind === 'create_category_link'
    ? `${sideName('template', effect, effects, batch)} in ${sideName('category', effect, effects, batch)}`
    : effect.inputs.name
}

/** A change to an existing Part, whose template or company may have only its number. */
function changeName(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  const { inputs, kind } = effect
  if (kind === 'parameter_change') {
    const template = inputName('template', effect, effects, batch) ?? `Parameter ${inputs.template}`
    return `${template}: ${inputs.expected} → ${inputs.data}`
  }
  const role = kind === 'add_supplier_part' ? 'supplier' : 'manufacturer'
  const unnamed = inputs[role] ? `company #${inputs[role]}` : `a new ${role}`
  const company = inputName(role, effect, effects, batch) ?? unnamed
  return `${inputs.MPN ?? inputs.SKU} · ${company}`
}

/** What an effect writes, worded as its row in the preparation; undefined when nothing names it. */
export function written(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  const { inputs, kind } = effect
  if (kind === 'parameter') {
    const template = inputName('template', effect, effects, batch)
    return template && `${template}: ${inputs.data}`
  }
  if (kind === 'manufacturer' || kind === 'supplier') {
    const company = inputName(kind, effect, effects, batch)
    return company && `${kind === 'supplier' ? inputs.SKU : inputs.MPN} · ${company}`
  }
  if (kind === 'create_part') {
    return inputs.name
  }
  if (isPartChange(effect)) {
    return changeName(effect, effects, batch)
  }
  return isCatalogueCreate(effect) ? recordName(effect, effects, batch) : undefined
}

/**
 * An effect's heading, which names the record it makes or the value it writes. `effects` are its
 * round's, then the batch's other rounds'.
 */
export function effectTitle(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  const name = written(effect, effects, batch)
  return name ? `${effect.label}: ${name}` : effect.label
}

/**
 * Whether later effects can need the record this one makes: a new catalogue record or manufacturer
 * part, or pages that their whole document goes beside.
 */
export const madeForOthers = (effect: Pick<Effect, 'kind'>) =>
  isCatalogueCreate(effect) || effect.kind === 'add_manufacturer_part' || isMakerFile(effect)

/** The unsent creates that need this one, directly or through another, and can still be sent. */
function dependantsOf(effect: Effect, effects: Effects) {
  const needed = new Set([effect.operation_key])
  // Effects come after the ones they need, so one pass follows a whole chain.
  return effects.filter((item) => {
    const waits =
      item.certainty === 'none' &&
      !ruledOut(item) &&
      item.dependencies.some((key) => needed.has(key))
    if (waits) {
      needed.add(item.operation_key)
    }
    const shown =
      isCatalogueCreate(item) ||
      isPartChange(item) ||
      isMakerFile(item) ||
      item.kind === 'create_part'
    return waits && shown
  })
}

/** A new record that others need, by kind and name, such as `category “Memory”`. */
export function quoted(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  if (isMakerFile(effect)) {
    return `file “${effect.inputs.comment}”`
  }
  if (effect.kind === 'create_part') {
    return `Part “${effect.inputs.name}”`
  }
  const noun = catalogueNoun(effect) ?? addedCompanyPart(effect) ?? 'manufacturer part'
  return `${noun} “${written(effect, effects, batch) ?? effect.inputs.MPN}”`
}

/** The records an unknown create holds back, by name; `named` is as in `effectTitle`. */
export function heldBack(
  effect: Effect,
  effects: Effects,
  batch: CaptureSnapshotDto,
  named: Effects = effects,
) {
  // A new Part's own manufacturer part holds back only the files that go on it.
  const holds = madeForOthers(effect) || effect.kind === 'manufacturer'
  if (!holds || effect.certainty !== 'unknown') {
    return []
  }
  return dependantsOf(effect, effects).map((item) => {
    const name = quoted(item, named, batch)
    return item.kind === 'create_part' ? `${name} with its records and stock` : name
  })
}

/**
 * The new record a change to an existing Part, or a file on a manufacturer part, waits for while
 * that record's result isn't known.
 */
export function awaitedRecord(
  effect: Effect,
  effects: Effects,
  batch: CaptureSnapshotDto,
  named: Effects = effects,
) {
  const unknown = effects.find(
    (item) => item.certainty === 'unknown' && dependantsOf(item, effects).includes(effect),
  )
  return (isPartChange(effect) || isMakerFile(effect)) && unknown
    ? quoted(unknown, named, batch)
    : undefined
}

const FIELDS: Record<string, string> = {
  data: 'value',
  content: 'text',
  parent: 'parent category',
  template: 'parameter template',
}
const listed = new Intl.ListFormat('en')

/** How a refused value can be added when no later round can send it, by what it was for. */
const IN_INVENTREE = {
  part: 'Add it to the Part in InvenTree instead.',
  change: 'Change it on the Part in InvenTree instead.',
  item: 'Set it on the stock item in InvenTree instead.',
  note: 'Add it to the stock item in InvenTree instead.',
} as const

/** Null for a record of its own, or a kind whose refusal settles nothing. */
const WRITTEN_TO: Record<Effect['kind'], keyof typeof IN_INVENTREE | null> = {
  create_category: null,
  create_template: null,
  create_category_link: null,
  create_manufacturer: null,
  create_location: null,
  create_company: null,
  create_part: null,
  create_stock: null,
  parameter: 'part',
  parameter_fill: 'part',
  manufacturer: 'part',
  supplier: 'part',
  parameter_change: 'change',
  add_manufacturer_part: 'part',
  add_supplier_part: 'part',
  part_attachment: null,
  datasheet_fill: null,
  stock_attachment: null,
  manufacturer_datasheet: null,
  part_image: 'part',
  link_stock_barcode: 'item',
  stock_tags: 'item',
  stock_note: 'note',
}

/** What a refused update left as it was, for one that changes something but a value. */
const UNCHANGED: Partial<Record<Effect['kind'], string>> = {
  part_image: 'the Part’s image wasn’t changed',
  link_stock_barcode: 'the stock item’s barcode wasn’t changed',
  stock_tags: 'the stock item’s tags weren’t changed',
}

/**
 * What to do about a refused value: its own round never sends it again, but a later one can once
 * the lot that needs it can be approved again. Empty when nothing here says.
 */
function wayOn({ kind, may_prepare_again: again, prepared_again: later }: Effect) {
  if (later) {
    return ` Prepared again in round ${later.round_number}.`
  }
  if (again) {
    // A new location or supplier is a draft of the batch's settings, which Capture holds.
    const place = kind === 'create_location' || kind === 'create_company' ? 'Capture' : 'Review'
    return ` Correct it in ${place}, then prepare again.`
  }
  const target = WRITTEN_TO[kind]
  return target ? ` ${IN_INVENTREE[target]}` : ''
}

const fieldList = (effect: Effect) =>
  listed.format(
    (effect.refused_fields ?? []).map((field) => FIELDS[field] ?? field.replaceAll('_', ' ')),
  )

/** The same for an update, which is refused with the record it was sent to still named. */
function updateRefusal(effect: Effect) {
  const fields = fieldList(effect)
  const refusal = fields ? `InvenTree refused the new ${fields}` : 'InvenTree refused this change'
  const unchanged = UNCHANGED[effect.kind] ?? 'the value wasn’t changed'
  return `${refusal}, so ${unchanged}. It isn’t sent again.${wayOn(effect)}`
}

/** Why nothing came of a write InvenTree answered as invalid, and what can be done instead. */
export function refusalText(effect: Effect) {
  if (effect.remote_pks.length > 0) {
    return updateRefusal(effect)
  }
  const note = effect.kind === 'stock_note'
  const noun = note ? 'stock note' : catalogueNoun(effect)
  const added = addedCompanyPart(effect) ?? 'value'
  const after = `so nothing was created. It isn’t sent again.${wayOn(effect)}`
  if (!noun) {
    return `InvenTree refused this ${added}, ${after}`
  }
  const fields = fieldList(effect)
  if (fields) {
    return `InvenTree refused this ${noun}’s ${fields}, ${after}`
  }
  // Only a catalogue record can repeat one InvenTree has.
  const repeated = note ? '' : ' It may already have the same record.'
  return `InvenTree refused this ${noun} without naming a field, ${after}${repeated}`
}

/** Whether an effect never will be sent, because a record it needs is gone or was never made. */
export const ruledOut = (effect: Effect) =>
  effect.target_deleted === true || effect.not_sent_because !== undefined

/** Why a step that needs another record never will be sent, when that record wasn't deleted. */
const NEVER_SENT: Record<NonNullable<Effect['not_sent_because']>, string> = {
  not_made: 'a record it needs was never made.',
  kept_as_found: 'a record it needs was kept as it is, not as this round planned it.',
}

/** The same for a manufacturer part added to an existing Part, which needs only its manufacturer. */
const MANUFACTURER_PART_NEVER_SENT: typeof NEVER_SENT = {
  not_made: 'its manufacturer was never added.',
  kept_as_found: 'its manufacturer was kept as it is, not as this round planned it.',
}

/** The manufacturer part of its own round that a supplier part is of or a file goes on. */
export interface NeededPart {
  /** Undefined for the pages a whole document goes beside, and when nothing names it. */
  name?: string
  /** It is those pages. */
  pages?: boolean
  /** The operator kept the record found for it, which isn't what was sent. */
  kept: boolean
}

function neededText(kind: Effect['kind'], { name, pages }: NeededPart) {
  if (pages) {
    return 'the datasheet it goes beside'
  }
  const part = name ? `the manufacturer part “${name}”` : 'the manufacturer part'
  return `${part} it ${kind === 'add_supplier_part' ? 'is of' : 'goes on'}`
}

/** `NEVER_SENT` for one step; a line's own steps can also be ruled out by its refused barcode link. */
export function neverSentBecause(
  { kind, not_sent_because: because, stock_item: item }: Effect,
  needed?: NeededPart,
) {
  if (!because) {
    return null
  }
  if (needed) {
    const part = neededText(kind, needed)
    return needed.kept
      ? `${part} was kept as it is, not as this round planned it.`
      : `${part} was never added.`
  }
  if (kind === 'add_manufacturer_part') {
    return MANUFACTURER_PART_NEVER_SENT[because]
  }
  return because === 'not_made' && item
    ? `stock item #${item} was never linked to this line’s intake barcode.`
    : NEVER_SENT[because]
}

/** Whether an effect's Part never will be made, since a record it needs was deleted; any Part, for stock. */
export function partNeverMade(effect: Effect, effects: Effects) {
  return effects.some(
    (item) =>
      item.kind === 'create_part' &&
      item.target_deleted === true &&
      item.operation_key !== effect.operation_key &&
      (effect.kind === 'create_stock' || item.part_subject_id === effect.part_subject_id),
  )
}

/** Whether an unsent effect is a step on a stock line this round will never add. */
export function stockNeverAdded(effect: Effect, effects: Effects) {
  return (
    effect.certainty === 'none' &&
    effects.some(
      (item) =>
        item.kind === 'create_stock' &&
        ruledOut(item) &&
        effect.dependencies.includes(item.operation_key),
    )
  )
}
