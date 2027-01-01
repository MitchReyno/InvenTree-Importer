import {
  referenceKey,
  type CaptureSnapshotDto,
  type CatalogueRecordDto,
  type CategoryReferenceDto,
} from '@invimport/contracts'
import { categoryChoices } from './catalogue-drafts'
import { heldPk, withoutReplaced, type CatalogueOption } from './catalogue-options'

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
): CatalogueOption[] {
  const observations = new Map(batch.observations.map((item) => [item.id, item]))
  const excluded = exclude && referenceKey(exclude)
  const choices = withoutReplaced(
    batch,
    categoryChoices(batch).filter((choice) => referenceKey(choice.reference) !== excluded),
    value,
  )
  const changed = forPart ? changedKinds(batch, records) : new Set<string>()
  const drafts = new Map(
    batch.catalogue_drafts.map((draft) => [`draft:${draft.draft_id}`, draft.value]),
  )
  const current = new Map(records.map((record) => [record.pk, record]))
  const options = choices.flatMap((choice) => {
    const pk = heldPk(batch, choice.value)
    if (pk !== null && changed.has(pk) && choice.value !== value) {
      return []
    }
    const observation = observations.get(choice.value)
    const parentOnly = forPart && observation?.structural === true
    const name = placed(choice.label, observation?.path)
    return [
      {
        value: choice.value,
        known: [
          observation
            ? { name: observation.label, path: observation.path }
            : { name: draftName(drafts.get(choice.value)) ?? choice.label },
          ...inventreeNames(current.get(pk ?? '')),
        ],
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

function inventreeNames(record: CatalogueRecordDto | undefined) {
  return record?.kind === 'category' ? [{ name: record.name, path: record.path }] : []
}

/** A draft's name alone; its label adds that it is new. */
function draftName(value: object | undefined) {
  return value && 'name' in value && typeof value.name === 'string' ? value.name : undefined
}

/** The InvenTree matches the batch doesn't hold, in the order given. */
export function unreadCategories(
  batch: CaptureSnapshotDto,
  records: readonly CatalogueRecordDto[],
  { forPart, exclude }: Pick<Rules, 'forPart' | 'exclude'>,
): CatalogueOption[] {
  const held = new Set(categoryChoices(batch).map((choice) => heldPk(batch, choice.value)))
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
        known: inventreeNames(record),
        label: optionLabel(`${placed(record.name, record.path)} · #${record.pk}`, parentOnly),
        pk: record.pk,
        disabled: parentOnly,
        record,
      },
    ]
  })
}
