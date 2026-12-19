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

/** How a value compares with the earlier stage's value it replaces. */
export type ComparedIdentifier = 'part_number' | 'company'

export interface SourcesSummaryInput<
  S extends { kind: SourceSummaryKind },
  E extends { value: string },
  A = never,
> {
  /** The value's sources, already resolved to their entries. */
  sources: readonly S[]
  /** Other values the value's own sources gave. */
  alternatives?: readonly A[]
  /** The value as it replaces earlier stages' values for the same field. */
  replaced?: { identifier: ComparedIdentifier; value: string; earlier: readonly E[] }
}

export interface SourcesSummary<S, E, A = never> {
  count: number
  /** Each kind present, with how many sources are of it. */
  kinds: { kind: SourceSummaryKind; count: number }[]
  sources: S[]
  /** The value has alternatives, or replaced an earlier stage's value with a different one. */
  conflict: boolean
  /** Other values the value's own sources gave. */
  alternatives: A[]
  /** The earlier stages' values it replaced with a different one. */
  differing: E[]
  /** How many different values are in conflict, this one included; 0 when there is no conflict. */
  conflicting: number
}

/**
 * Whether a later value only restates or extends an earlier one. A part number that begins with
 * the earlier one adds a suffix to it; companies follow Match's company rule.
 */
function refines(identifier: ComparedIdentifier, earlier: string, later: string) {
  if (identifier === 'company') {
    return companiesAgree(earlier, later)
  }
  return partNumber(later).startsWith(partNumber(earlier))
}

function countKinds(sources: readonly { kind: SourceSummaryKind }[]) {
  const kinds: SourcesSummary<never, never>['kinds'] = []
  for (const kind of SOURCE_SUMMARY_KINDS) {
    const count = sources.filter((source) => source.kind === kind).length
    if (count > 0) {
      kinds.push({ kind, count })
    }
  }
  return kinds
}

/** A value's sources summary: how many, of which kinds, and whether they conflict. */
export function summariseSources<
  S extends { kind: SourceSummaryKind },
  E extends { value: string },
  A = never,
>(input: SourcesSummaryInput<S, E, A>): SourcesSummary<S, E, A> {
  const replaced = input.replaced
  const differing = replaced
    ? replaced.earlier.filter(
        (earlier) => !refines(replaced.identifier, earlier.value, replaced.value),
      )
    : []
  const alternatives = [...(input.alternatives ?? [])]
  const others = alternatives.length + differing.length
  const conflicting = others > 0 ? others + 1 : 0
  return {
    count: input.sources.length,
    kinds: countKinds(input.sources),
    sources: [...input.sources],
    conflict: conflicting > 0,
    alternatives,
    differing,
    conflicting,
  }
}
