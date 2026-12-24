import {
  specReferenceLabel,
  type CaptureSnapshotDto,
  type CatalogueDraftKind,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import { DRAFT_KIND_LABELS, draftOf } from '#/records/catalogue-drafts'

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

/** What an effect writes, worded as its row in the preparation; undefined when nothing names it. */
function written(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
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

/** The unsent creates that need this one, directly or through another. */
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
    return waits && (isCatalogueCreate(item) || item.kind === 'create_part')
  })
}

/** A catalogue create's record by kind and name, such as `category “Memory”`. */
export const quoted = (effect: Effect, effects: Effects, batch: CaptureSnapshotDto) =>
  `${catalogueNoun(effect)} “${recordName(effect, effects, batch)}”`

/** The records an unknown catalogue create holds back, by name; `named` is as in `effectTitle`. */
export function heldBack(
  effect: Effect,
  effects: Effects,
  batch: CaptureSnapshotDto,
  named: Effects = effects,
) {
  if (!isCatalogueCreate(effect) || effect.certainty !== 'unknown') {
    return []
  }
  return dependantsOf(effect, effects).map((item) =>
    item.kind === 'create_part'
      ? `Part “${item.inputs.name}” with its records and stock`
      : quoted(item, named, batch),
  )
}

const FIELDS: Record<string, string> = {
  parent: 'parent category',
  template: 'parameter template',
}
const listed = new Intl.ListFormat('en')

/**
 * How a value InvenTree refused can still be added, by what it was for. Its round never sends it
 * again, and holds its lots and drafts, so they can't go into a later one.
 */
const WAY_ON = {
  part: 'Add it to the Part in InvenTree instead.',
  draft: 'To send a corrected one, make a new draft for a new lot.',
  lot: 'To send a corrected value, add a new lot.',
} as const

/** Null for a kind whose refusal settles nothing, so it is never called refused. */
const CORRECTED_BY: Record<Effect['kind'], keyof typeof WAY_ON | null> = {
  create_category: 'draft',
  create_template: 'draft',
  create_category_link: 'draft',
  create_manufacturer: 'draft',
  create_location: 'draft',
  create_company: 'draft',
  create_part: 'lot',
  create_stock: 'lot',
  parameter: 'part',
  parameter_fill: 'part',
  manufacturer: 'part',
  supplier: 'part',
  part_attachment: null,
  datasheet_fill: null,
  stock_attachment: null,
  part_image: null,
  link_stock_barcode: null,
  stock_tags: null,
}

/** Why nothing came of a create InvenTree answered as invalid, and what can be done instead. */
export function refusalText(effect: Effect) {
  const noun = catalogueNoun(effect)
  const by = CORRECTED_BY[effect.kind]
  const after = `so nothing was created. It isn’t sent again.${by ? ` ${WAY_ON[by]}` : ''}`
  if (!noun) {
    return `InvenTree refused this value, ${after}`
  }
  const fields = (effect.refused_fields ?? []).map(
    (field) => FIELDS[field] ?? field.replaceAll('_', ' '),
  )
  return fields.length
    ? `InvenTree refused this ${noun}’s ${listed.format(fields)}, ${after}`
    : `InvenTree refused this ${noun} without naming a field, ${after} It may already have the same record.`
}

/** Whether an effect never will be sent, because a record it needs is gone or was never made. */
export const ruledOut = (effect: Effect) =>
  effect.target_deleted === true || effect.not_sent_because !== undefined

/** Why a step that needs another record never will be sent, when that record wasn't deleted. */
export const NEVER_SENT: Record<NonNullable<Effect['not_sent_because']>, string> = {
  not_made: 'a record it needs was never made.',
  kept_as_found: 'a record it needs was kept as it is, not as this round planned it.',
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
