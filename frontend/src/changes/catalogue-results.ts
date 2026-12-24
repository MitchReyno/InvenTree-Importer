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

const SIDES = {
  category: { model: 'category', noun: 'category' },
  template: { model: 'parameter_template', noun: 'template' },
} as const

/** A record a link joins: made in this round, read into the batch, or drafted before it. */
function sideName(
  side: keyof typeof SIDES,
  link: Effect,
  effects: Effects,
  batch: CaptureSnapshotDto,
) {
  const { model, noun } = SIDES[side]
  const key = link.inputs[`${side}_operation_key`]
  if (key) {
    return effects.find((effect) => effect.operation_key === key)?.inputs.name ?? `a new ${noun}`
  }
  const pk = link.inputs[side]
  const observed = (batch.observations ?? []).find((item) => item.model === model && item.pk === pk)
  if (observed) {
    return observed.label
  }
  // An earlier round can have made it from a draft, which no observation names.
  const draft = draftOf(batch, link.part_subject_id)
  const label = draft?.kind === 'category_parameter' && specReferenceLabel(batch, draft.value[side])
  return label ? label.replace(/ \(new\)$/, '') : `${noun} #${pk}`
}

/** What a catalogue create's record is called, as it was sent rather than as its draft is now. */
function recordName(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  return effect.kind === 'create_category_link'
    ? `${sideName('template', effect, effects, batch)} in ${sideName('category', effect, effects, batch)}`
    : effect.inputs.name
}

/** An effect's heading, which names the record a catalogue create makes. */
export function effectTitle(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  return isCatalogueCreate(effect)
    ? `${effect.label}: ${recordName(effect, effects, batch)}`
    : effect.label
}

/** The unsent creates that need this one, directly or through another. */
function dependantsOf(effect: Effect, effects: Effects) {
  const needed = new Set([effect.operation_key])
  // Effects come after the ones they need, so one pass follows a whole chain.
  return effects.filter((item) => {
    const waits =
      item.certainty === 'none' &&
      !item.target_deleted &&
      item.dependencies.some((key) => needed.has(key))
    if (waits) {
      needed.add(item.operation_key)
    }
    return waits && (isCatalogueCreate(item) || item.kind === 'create_part')
  })
}

const quoted = (effect: Effect, effects: Effects, batch: CaptureSnapshotDto) =>
  `${catalogueNoun(effect)} “${recordName(effect, effects, batch)}”`

/** The records an unknown catalogue create holds back, by name. */
export function heldBack(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  if (!isCatalogueCreate(effect) || effect.certainty !== 'unknown') {
    return []
  }
  return dependantsOf(effect, effects).map((item) =>
    item.kind === 'create_part'
      ? `Part “${item.inputs.name}” with its records and stock`
      : quoted(item, effects, batch),
  )
}

/**
 * The records of this round an unsent effect waits for: each it depends on, or names in its input,
 * that an inspection found changed or couldn't read (`neededCatalogueCreates`, `recordUsable`).
 */
export function waitingFor(effect: Effect, effects: Effects, batch: CaptureSnapshotDto) {
  if (effect.certainty !== 'none' || effect.target_deleted || effect.recovery_action) {
    return []
  }
  const needed = [...effect.dependencies, ...Object.values(effect.inputs)]
  return effects
    .filter(
      (item) =>
        isCatalogueCreate(item) &&
        needed.includes(item.operation_key) &&
        item.certainty === 'confirmed' &&
        (item.verification === 'missing_or_changed' || item.verification === 'unavailable'),
    )
    .map((item) => `the new ${quoted(item, effects, batch)}`)
}

const FIELDS: Record<string, string> = {
  parent: 'parent category',
  template: 'parameter template',
}
const listed = new Intl.ListFormat('en')

/** Why nothing came of a create InvenTree answered as invalid. */
export function refusalText(effect: Effect) {
  const noun = catalogueNoun(effect)
  const open = 'The round stays open, so a corrected value cannot be sent yet.'
  if (!noun) {
    return `InvenTree refused this value, so nothing was created. ${open}`
  }
  const fields = (effect.refused_fields ?? []).map(
    (field) => FIELDS[field] ?? field.replaceAll('_', ' '),
  )
  return fields.length
    ? `InvenTree refused this ${noun}’s ${listed.format(fields)}, so nothing was created. ${open}`
    : `InvenTree refused this ${noun} without naming a field, so nothing was created. It may already have the same record. ${open}`
}

/** Whether an effect belongs to a Part this round will never create; any such Part, for stock. */
export function partNeverMade(effect: Effect, effects: Effects) {
  return effects.some(
    (item) =>
      item.kind === 'create_part' &&
      item.target_deleted === true &&
      item.operation_key !== effect.operation_key &&
      (effect.kind === 'create_stock' || item.part_subject_id === effect.part_subject_id),
  )
}
