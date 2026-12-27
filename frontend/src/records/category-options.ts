import {
  referenceKey,
  type CaptureSnapshotDto,
  type CatalogueRecordDto,
  type CategoryReferenceDto,
} from '@invimport/contracts'
import { categoryChoices } from './catalogue-drafts'

type CatalogueCategory = Extract<CatalogueRecordDto, { kind: 'category' }>

/** A category the picker lists: one the batch holds, or an InvenTree one it would read. */
export type CategoryOption = {
  /** The batch's value for it, or `inventree:<pk>` for one not read yet. */
  value: string
  label: string
  /** Its InvenTree ID, which a typed ID matches; a draft has none. */
  pk?: string
  disabled: boolean
  /** The InvenTree record to read when it is chosen. */
  record?: CatalogueCategory
}

type Rules = {
  /** What InvenTree just answered, which corrects a held category's kind. */
  records?: readonly CatalogueRecordDto[]
  /** A Part can't go in a category that holds only subcategories; a new category can. */
  forPart: boolean
  /** The chosen value, which stays listed when a later read of the same category replaced it. */
  value: string
  /** The category being moved from, or the draft being placed, which can't be the answer. */
  exclude?: CategoryReferenceDto
}

const PARENT_ONLY = ' · holds only subcategories'

/** A path tells categories that share a name apart; one at the top level is its own name. */
function placed(name: string, path: string | undefined) {
  return path && path !== name ? `${name} · ${path}` : name
}

function optionLabel(name: string, parentOnly: boolean) {
  return parentOnly ? `${name}${PARENT_ONLY}` : name
}

/**
 * The held categories InvenTree now answers with another kind, by ID. A Part's picker offers each
 * as InvenTree has it, so choosing one reads it again.
 */
function changedKinds(batch: CaptureSnapshotDto, records: readonly CatalogueRecordDto[]) {
  const now = new Map(
    records.flatMap((record) => (record.kind === 'category' ? [[record.pk, record] as const] : [])),
  )
  const latest = new Map(
    batch.observations.flatMap((item) =>
      item.model === 'category' && item.target_context_id === batch.target_context_id
        ? [[item.pk, item.structural ?? false] as const]
        : [],
    ),
  )
  return new Set(
    [...latest].flatMap(([pk, structural]) => {
      const record = now.get(pk)
      return record && record.structural !== structural ? [pk] : []
    }),
  )
}

/** The batch's categories, then its category drafts. */
export function heldCategories(
  batch: CaptureSnapshotDto,
  { forPart, value, exclude, records = [] }: Rules,
): CategoryOption[] {
  const observations = new Map(batch.observations.map((item) => [item.id, item]))
  const excluded = exclude && referenceKey(exclude)
  const choices = categoryChoices(batch).filter(
    (choice) => referenceKey(choice.reference) !== excluded,
  )
  // Reading a category again keeps both observations: list the latest, or the one chosen.
  const shown = new Map<string, string>()
  for (const choice of choices) {
    const pk = heldPk(batch, choice.reference)
    if (pk && shown.get(pk) !== value) {
      shown.set(pk, choice.value)
    }
  }
  const changed = forPart ? changedKinds(batch, records) : new Set<string>()
  const options = choices.flatMap((choice) => {
    const pk = heldPk(batch, choice.reference)
    const replaced = pk !== null && changed.has(pk) && choice.value !== value
    if (replaced || (pk && shown.get(pk) !== choice.value)) {
      return []
    }
    const observation = observations.get(choice.value)
    const parentOnly = forPart && observation?.structural === true
    const name = placed(choice.label, observation?.path)
    return [
      {
        value: choice.value,
        label: optionLabel(name, parentOnly),
        ...(observation ? { pk: observation.pk } : {}),
        disabled: parentOnly,
      },
    ]
  })
  // Two read before paths were kept can still share a name; their IDs tell them apart.
  const named = new Map<string, number>()
  for (const { label } of options) {
    named.set(label, (named.get(label) ?? 0) + 1)
  }
  return options.map((option) =>
    option.pk && named.get(option.label)! > 1
      ? { ...option, label: `${option.label} · #${option.pk}` }
      : option,
  )
}

/** The ID of a category read in the batch's own target; one from an earlier target is not held. */
function heldPk(batch: CaptureSnapshotDto, reference: CategoryReferenceDto) {
  return 'pk' in reference && reference.target_context_id === batch.target_context_id
    ? reference.pk
    : null
}

/** The InvenTree matches the batch doesn't hold, in the order given. */
export function unreadCategories(
  batch: CaptureSnapshotDto,
  records: readonly CatalogueRecordDto[],
  { forPart, exclude }: Pick<Rules, 'forPart' | 'exclude'>,
): CategoryOption[] {
  const held = new Set(categoryChoices(batch).map(({ reference }) => heldPk(batch, reference)))
  if (forPart) {
    for (const pk of changedKinds(batch, records)) {
      held.delete(pk)
    }
  }
  return records.flatMap((record) => {
    if (record.kind !== 'category' || held.has(record.pk)) {
      return []
    }
    if (exclude && 'pk' in exclude && exclude.pk === record.pk) {
      return []
    }
    const parentOnly = forPart && record.structural
    return [
      {
        value: `inventree:${record.pk}`,
        label: optionLabel(`${placed(record.name, record.path)} · #${record.pk}`, parentOnly),
        pk: record.pk,
        disabled: parentOnly,
        record,
      },
    ]
  })
}

/** Whether an option's text holds every typed word, or its ID is the number typed. */
export function categoryMatches(option: Pick<CategoryOption, 'label' | 'pk'>, typed: string) {
  const text = option.label.toLowerCase()
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  return option.pk === typed.trim() || words.every((word) => text.includes(word))
}
