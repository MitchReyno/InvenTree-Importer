import { companiesAgree, partNumber } from './identifiers.ts'

/** The kinds a value's sources are counted by, in the order they are listed. */
export const SOURCE_SUMMARY_KINDS = [
  'photo',
  'document',
  'observation',
  'note',
  'answer',
  'web_page',
] as const
export type SourceSummaryKind = (typeof SOURCE_SUMMARY_KINDS)[number]

/**
 * How a field's values are compared: part numbers after normalisation, companies by Match's
 * company rule, and anything else, such as Examine's facts, exactly.
 */
export type ValueComparison = 'part_number' | 'company' | 'exact'

/** Another value given for the field, and who gave it: opaque to the summary. */
export interface GivenValue<G> {
  value: unknown
  from: G
}

export interface SourcesSummaryInput<S extends { kind: SourceSummaryKind }, G = never> {
  /** The value shown. */
  value: unknown
  compare: ValueComparison
  /** The value's sources, already resolved to their entries. */
  sources: readonly S[]
  /** Other values the value's own sources gave. */
  alternatives?: readonly GivenValue<G>[]
  /** Earlier stages' values for the field, which the shown value replaced. */
  earlier?: readonly GivenValue<G>[]
}

/** One value in conflict with the shown one, with everyone who gave it, in the order given. */
export interface ConflictingValue<G> {
  value: unknown
  from: G[]
}

export interface SourcesSummary<S, G = never> {
  count: number
  /** Each kind present, with how many sources are of it. */
  kinds: { kind: SourceSummaryKind; count: number }[]
  sources: S[]
  /** Other values are in conflict with the shown one. */
  conflict: boolean
  /** Each different value in conflict, once; earlier stages' values first, then alternatives. */
  others: ConflictingValue<G>[]
  /** How many different values are in conflict, the shown one included; 0 when there is none. */
  conflicting: number
}

/** JSON with object keys sorted, so two facts that differ only in key order compare equal. */
export function keySortedJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(keySortedJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${keySortedJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** Whether two values are the same value for the field. */
function sameValue(compare: ValueComparison, a: unknown, b: unknown) {
  if (compare === 'exact' || typeof a !== 'string' || typeof b !== 'string') {
    return keySortedJson(a) === keySortedJson(b)
  }
  return compare === 'company' ? companiesAgree(a, b) : partNumber(a) === partNumber(b)
}

/**
 * Whether a later value only restates or extends an earlier one (CS-6). A part number that begins
 * with the earlier one adds a suffix to it; other values must be the same.
 */
function refines(compare: ValueComparison, earlier: unknown, later: unknown) {
  if (compare === 'part_number' && typeof earlier === 'string' && typeof later === 'string') {
    return partNumber(later).startsWith(partNumber(earlier))
  }
  return sameValue(compare, earlier, later)
}

function countKinds(sources: readonly { kind: SourceSummaryKind }[]) {
  const kinds: SourcesSummary<never>['kinds'] = []
  for (const kind of SOURCE_SUMMARY_KINDS) {
    const count = sources.filter((source) => source.kind === kind).length
    if (count > 0) {
      kinds.push({ kind, count })
    }
  }
  return kinds
}

/**
 * A value's sources summary: how many, of which kinds, and the different values in conflict with
 * it. Each other value joins the first group whose value it is the same as, so the result does not
 * depend on Match's company rule being transitive.
 */
export function summariseSources<S extends { kind: SourceSummaryKind }, G = never>(
  input: SourcesSummaryInput<S, G>,
): SourcesSummary<S, G> {
  const { compare, value: shown } = input
  const differing = [
    ...(input.earlier ?? []).filter((earlier) => !refines(compare, earlier.value, shown)),
    ...(input.alternatives ?? []).filter(
      (alternative) => !sameValue(compare, alternative.value, shown),
    ),
  ]
  const others: ConflictingValue<G>[] = []
  for (const given of differing) {
    const group = others.find((other) => sameValue(compare, other.value, given.value))
    if (group) {
      group.from.push(given.from)
    } else {
      others.push({ value: given.value, from: [given.from] })
    }
  }
  return {
    count: input.sources.length,
    kinds: countKinds(input.sources),
    sources: [...input.sources],
    conflict: others.length > 0,
    others,
    conflicting: others.length > 0 ? others.length + 1 : 0,
  }
}
