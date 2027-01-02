import type { CaptureSnapshotDto, CatalogueRecordDto } from '@invimport/contracts'
import { normalizeReferenceText } from '#/capture/reference-rank'

/** A record a picker lists: one the batch holds, or an InvenTree one it would read. */
export type CatalogueOption = {
  /** The batch's value for it, or `inventree:<pk>` for one not read yet. */
  value: string
  /**
   * Each name it goes by, with its path when it has one: as the batch read it and as InvenTree has
   * it now, which differ once it is moved or renamed, or was read before paths were kept.
   */
  known: readonly { name: string; path?: string }[]
  label: string
  /** Its InvenTree ID, which a typed ID matches; a draft has none. */
  pk?: string
  disabled: boolean
  /** The InvenTree record to read when it is chosen. */
  record?: Pick<CatalogueRecordDto, 'pk' | 'name'>
}

/**
 * The ID of the record a picker value stands for, when the batch read it in its own target. A
 * draft has none, and one read in an earlier target is not held.
 */
export function heldPk(batch: CaptureSnapshotDto, value: string) {
  const read = batch.observations.find((item) => item.id === value)
  return read && read.target_context_id === batch.target_context_id ? read.pk : null
}

/**
 * The choices without those a later read of the same record replaced, since reading one again keeps
 * both observations. The one chosen stays instead of the latest.
 */
export function withoutReplaced<C extends { value: string }>(
  batch: CaptureSnapshotDto,
  choices: readonly C[],
  value: string,
): C[] {
  const shown = new Map<string, string>()
  for (const choice of choices) {
    const pk = heldPk(batch, choice.value)
    if (pk && shown.get(pk) !== value) {
      shown.set(pk, choice.value)
    }
  }
  return choices.filter((choice) => {
    const pk = heldPk(batch, choice.value)
    return !pk || shown.get(pk) === choice.value
  })
}

const UNMATCHED = 5

type Closeness = [tier: number, length: number]

const byCloseness = (left: Closeness, right: Closeness) => left[0] - right[0] || left[1] - right[1]

/**
 * How closely an option answers the typed text: a tier, 0 the best, then how much longer than the
 * text it is. The tiers are its ID, whole name or whole path; the start of its name; every word in
 * its name; every word in its path, one of them in its name; every word in its path, so the words
 * may name only its parents.
 */
function closeness({ known, pk }: CatalogueOption, typed: string): Closeness {
  const text = normalizeReferenceText(typed)
  return pk === text
    ? [-1, 0]
    : known.map((named) => nameCloseness(named, text)).sort(byCloseness)[0]
}

function nameCloseness({ name, path }: CatalogueOption['known'][number], text: string): Closeness {
  const own = normalizeReferenceText(name)
  const place = normalizeReferenceText(path ?? name)
  const words = text.split(/[\s/]+/).filter(Boolean)
  if (own === text || place === text) {
    return [0, 0]
  }
  if (own.startsWith(text)) {
    return [1, own.length]
  }
  if (words.every((word) => own.includes(word))) {
    return [2, own.length]
  }
  if (words.every((word) => place.includes(word))) {
    return [words.some((word) => own.includes(word)) ? 3 : 4, place.length]
  }
  return [UNMATCHED, 0]
}

/**
 * The options for the typed text, in groups: the batch's `own` and InvenTree's `found`. A held
 * category InvenTree matched stays listed though its own text doesn't match, since InvenTree also
 * matches descriptions and near spellings. Each group lists its closest first and the group with
 * the closest leads, so Enter takes the closest of all; the batch's own lead when two are equal.
 */
export function matchingGroups(
  own: readonly CatalogueOption[],
  found: readonly CatalogueOption[],
  records: readonly CatalogueRecordDto[],
  typed: string,
): { label?: string; options: CatalogueOption[] }[] {
  const inventree = { label: 'In InvenTree', options: [...found] }
  if (!typed.trim()) {
    return [{ options: [...own] }, inventree]
  }
  const matched = new Map(records.map(({ pk }, at) => [pk, at]))

  const compare = (left: CatalogueOption | undefined, right: CatalogueOption | undefined) => {
    const [a, b] = [left, right].map((option): Closeness => {
      if (!option) {
        return [UNMATCHED + 1, 0]
      }
      const close = closeness(option, typed)
      // Those its own text doesn't match keep the order of `records`.
      return close[0] < UNMATCHED ? close : [UNMATCHED, matched.get(option.pk ?? '') ?? 0]
    })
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
  // TODO(#1516): a held category's outdated path ties with the category there now, and leads.
  const [ownBest, foundBest] = [held, inventree].map(({ options }) =>
    options.find(({ disabled }) => !disabled),
  )
  return compare(foundBest, ownBest) < 0 ? [inventree, held] : [held, inventree]
}
