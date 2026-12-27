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
  /** Its own name, without the path and marks `label` adds. */
  name: string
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
        name: choice.label,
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
        name: record.name,
        label: optionLabel(`${placed(record.name, record.path)} · #${record.pk}`, parentOnly),
        pk: record.pk,
        disabled: parentOnly,
        record,
      },
    ]
  })
}

/**
 * How well an option answers the typed text, 0 the best: its ID or whole name, the start of its
 * name, every word in its name, every word in its path, or none of these.
 */
function matchTier({ name, label, pk }: CategoryOption, typed: string) {
  const text = typed.trim().toLowerCase()
  const own = name.toLowerCase()
  const words = text.split(/\s+/)
  if (pk === text || own === text) {
    return 0
  }
  if (own.startsWith(text)) {
    return 1
  }
  if (words.every((word) => own.includes(word))) {
    return 2
  }
  return words.every((word) => label.toLowerCase().includes(word)) ? 3 : UNMATCHED
}

const UNMATCHED = 4

/**
 * The options for the typed text, in groups: the batch's `own` and InvenTree's `found`. A held
 * category InvenTree matched stays listed though its own text doesn't match, since InvenTree also
 * matches descriptions and near spellings. The group with the best match leads, and each lists its
 * best first, so Enter never takes a weaker match than one the operator named.
 */
export function matchingGroups(
  own: readonly CategoryOption[],
  found: readonly CategoryOption[],
  records: readonly CatalogueRecordDto[],
  typed: string,
): { label?: string; options: CategoryOption[] }[] {
  const inventree = { label: 'In InvenTree', options: [...found] }
  if (!typed.trim()) {
    return [{ options: [...own] }, inventree]
  }
  const matched = new Set(records.map(({ pk }) => pk))

  const tier = (option: CategoryOption) => matchTier(option, typed)

  const ranked = (options: readonly CategoryOption[]) =>
    [...options].sort((left, right) => tier(left) - tier(right))

  const held = {
    options: ranked(
      own.filter(
        (option) => tier(option) < UNMATCHED || (option.pk !== undefined && matched.has(option.pk)),
      ),
    ),
  }
  inventree.options = ranked(found)

  // Enter skips an option that can't be chosen.
  const best = ({ options }: { options: CategoryOption[] }) =>
    Math.min(...options.filter(({ disabled }) => !disabled).map(tier), UNMATCHED + 1)

  return best(inventree) < best(held) ? [inventree, held] : [held, inventree]
}
