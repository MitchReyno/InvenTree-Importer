import {
  referenceKey,
  type CaptureSnapshotDto,
  type CatalogueRecordDto,
  type CategoryReferenceDto,
} from '@invimport/contracts'
import { normalizeReferenceText } from '#/capture/reference-rank'
import { categoryChoices } from './catalogue-drafts'

type CatalogueCategory = Extract<CatalogueRecordDto, { kind: 'category' }>

/** `lostName` and `lostPath` mark what its category has lost, or may have. */
type KnownName = { name: string; path?: string; lostName?: boolean; lostPath?: boolean }

/** A category the picker lists: one the batch holds, or an InvenTree one it would read. */
export type CategoryOption = {
  /** The batch's value for it, or `inventree:<pk>` for one not read yet. */
  value: string
  /**
   * Each name it goes by, with its path when known: as the batch read it and as InvenTree has it
   * now, which differ once it is moved or renamed, or was read before paths were kept.
   */
  known: readonly KnownName[]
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
  /** All InvenTree has answered, matching or not, oldest first; `records` when left out. */
  answered?: readonly CatalogueRecordDto[]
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
  { forPart, value, exclude, records = [], answered = records }: Rules,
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
  const drafts = new Map(
    batch.catalogue_drafts.map((draft) => [`draft:${draft.draft_id}`, draft.value]),
  )
  const current = currentCategories(answered)
  const matched = new Set(records.map((record) => record.pk))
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
        known:
          observation && pk
            ? heldNames(observation, current, matched)
            : [
                {
                  name: draftName(drafts.get(choice.value)) ?? choice.label,
                  path: observation?.path,
                },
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

type CurrentCategories = {
  byPk: ReadonlyMap<string, CatalogueCategory>
  /** The ID last seen at each path. Names under one parent differ, so a path has one category. */
  atPath: ReadonlyMap<string, string>
}

type Named = { pk: string; name: string; path?: string; parent_pk?: string | null }

/**
 * The path that tells a category from every other, if it has one. The server gives the name alone
 * for one that InvenTree sends no path for, and a "/" in a name reads as a level.
 */
function placeOf({ name, path, parent_pk: parent }: Named) {
  const standsIn = Boolean(parent) && path === name
  return standsIn || name.includes('/') ? undefined : path
}

/** InvenTree's categories from its answers, oldest first: the last of each counts. */
function currentCategories(answered: readonly CatalogueRecordDto[]): CurrentCategories {
  const categories = answered.filter((record) => record.kind === 'category')
  const byPk = new Map(categories.map((record) => [record.pk, record]))
  const atPath = new Map<string, string>()
  for (const record of categories) {
    const place = placeOf(record)
    if (place !== undefined && byPk.get(record.pk) === record) {
      atPath.set(place, record.pk)
    }
  }
  return { byPk, atPath }
}

/**
 * A category's name and path as one answer gave them. If another is at that path since, this one
 * was moved or renamed, so its name is in doubt as well.
 */
function answeredName(named: Named, { atPath }: CurrentCategories): KnownName {
  const place = placeOf(named)
  const holder = place === undefined ? undefined : atPath.get(place)
  const replaced = holder !== undefined && holder !== named.pk
  return { name: named.name, path: named.path, lostName: replaced, lostPath: replaced }
}

/**
 * How a held category is known: as the batch read it, and as InvenTree last had it if it is among
 * the matches, which are what correct its kind as well.
 */
function heldNames(
  { pk, label, path }: CaptureSnapshotDto['observations'][number],
  current: CurrentCategories,
  matched: ReadonlySet<string>,
): KnownName[] {
  const read = { pk, name: label, path }
  const now = current.byPk.get(pk)
  const known = answeredName(read, current)
  if (!now) {
    return [known]
  }
  const latest = answeredName(now, current)
  const [was, is] = [placeOf(read), placeOf(now)]
  const moved = was !== undefined && is !== undefined && was !== is
  const lostName = latest.lostName || now.name !== label
  const lostPath = known.lostPath || moved || lostName
  return [{ ...known, lostName, lostPath }, ...(matched.has(pk) ? [latest] : [])]
}

/** A draft's name alone; its label adds that it is new. */
function draftName(value: object | undefined) {
  return value && 'name' in value && typeof value.name === 'string' ? value.name : undefined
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
  { forPart, exclude, answered = records }: Pick<Rules, 'forPart' | 'exclude' | 'answered'>,
): CategoryOption[] {
  const current = currentCategories(answered)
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
        known: [answeredName(record, current)],
        label: optionLabel(`${placed(record.name, record.path)} · #${record.pk}`, parentOnly),
        pk: record.pk,
        disabled: parentOnly,
        record,
      },
    ]
  })
}

const UNMATCHED = 5

type Closeness = [tier: number, length: number, lost: number]

const byCloseness = (left: Closeness, right: Closeness) =>
  left[0] - right[0] || left[1] - right[1] || left[2] - right[2]

/**
 * How closely an option answers the typed text: a tier, 0 the best, then how much longer than the
 * text it is, then 1 if only a name or path it no longer has matched.
 *
 * The tiers are its ID, whole name or whole path; the start of its name; every word in its name;
 * every word in its path, one of them in its name; every word in its path, so the words may name
 * only its parents.
 */
function closeness({ known, pk }: CategoryOption, typed: string): Closeness {
  const text = normalizeReferenceText(typed)
  return pk === text
    ? [0, 0, 0]
    : known.map((named) => nameCloseness(named, text)).sort(byCloseness)[0]
}

function nameCloseness(named: KnownName, text: string): Closeness {
  const own = normalizeReferenceText(named.name)
  const place = normalizeReferenceText(named.path ?? named.name)
  const words = text.split(/[\s/]+/).filter(Boolean)
  const lostName = named.lostName ? 1 : 0
  const lostPath = named.lostPath ? 1 : 0
  if (own === text && !lostName) {
    return [0, 0, 0]
  }
  if (own === text || place === text) {
    return [0, 0, place === text ? lostPath : lostName]
  }
  if (own.startsWith(text)) {
    return [1, own.length, lostName]
  }
  if (words.every((word) => own.includes(word))) {
    return [2, own.length, lostName]
  }
  if (words.every((word) => place.includes(word))) {
    return [words.some((word) => own.includes(word)) ? 3 : 4, place.length, lostPath]
  }
  return [UNMATCHED, 0, 0]
}

/**
 * The options for the typed text, in groups: the batch's `own` and InvenTree's `found`. A held
 * category InvenTree matched stays listed though its own text doesn't match, since InvenTree also
 * matches descriptions and near spellings. Each group lists its closest first and the group with
 * the closest leads, so Enter takes the closest of all; the batch's own lead when two are equal,
 * unless only a name or path it no longer has matched.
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

  const compare = (left: CategoryOption | undefined, right: CategoryOption | undefined) => {
    const [a, b] = [left, right].map((option): Closeness =>
      option ? closeness(option, typed) : [UNMATCHED + 1, 0, 0],
    )
    return byCloseness(a, b)
  }

  const listed = own.filter(
    (option) =>
      closeness(option, typed)[0] < UNMATCHED ||
      (option.pk !== undefined && matched.has(option.pk)),
  )
  const held = { options: listed.sort(compare) }
  inventree.options.sort(compare)
  // One that can't be chosen brings its group no further forward; Enter on it does nothing.
  const [ownBest, foundBest] = [held, inventree].map(({ options }) =>
    options.find(({ disabled }) => !disabled),
  )
  return compare(foundBest, ownBest) < 0 ? [inventree, held] : [held, inventree]
}
