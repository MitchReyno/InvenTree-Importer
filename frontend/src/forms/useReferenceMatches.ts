import { useEffect, useMemo, useRef, useState } from 'react'
import type { CatalogueCoverageDto, CatalogueRecordDto } from '@invimport/contracts'
import { rankReferences, type RankTier } from '#/capture/reference-rank'

export type PickerSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<{
  results: readonly CatalogueRecordDto[]
  exact: CatalogueRecordDto | null
  /** The exact ID typed, when InvenTree has no such record a picker can offer. */
  absent?: string
}>

/** An InvenTree record a picker offers; `detail` marks one found by the exact ID typed. */
export type ReferenceMatch = { record: CatalogueRecordDto; tier: RankTier | 'detail' }

const SEARCH_DEBOUNCE_MS = 250

function secondary(record: CatalogueRecordDto) {
  return 'path' in record ? [record.path, record.description] : [record.description]
}

/** What a picker says when it holds only part of InvenTree's records, or nothing. */
export function coverageText(coverage: CatalogueCoverageDto | null, noun: string) {
  return coverage?.truncated
    ? `Suggestions use ${coverage.loaded.toLocaleString('en')} of ${coverage.total.toLocaleString('en')} ${noun}. Refine the search or enter an exact ID.`
    : ''
}

type Asked = {
  input: string
  candidates: readonly CatalogueRecordDto[]
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  search: PickerSearch
  /** When `candidates` were last read: a newer read means the typed search is asked again too. */
  checkedAt?: number
}

/**
 * The InvenTree records matching a picker's typed text: the loaded candidates and a debounced
 * search of InvenTree, ranked together. An answer for text since replaced is dropped.
 */
export function useReferenceMatches({ input, candidates, status, search, checkedAt }: Asked) {
  const unavailable = status === 'unavailable'
  const [remote, setRemote] = useState<{
    search: PickerSearch
    query: string
    results: readonly CatalogueRecordDto[]
    exact: CatalogueRecordDto | null
    absent?: string
    failed: boolean
  } | null>(null)
  const [searching, setSearching] = useState(false)
  const generation = useRef(0)

  useEffect(() => {
    const query = input.trim()
    const mine = ++generation.current
    // An answer lasts while its text does, so it isn't taken for one to the same text typed later.
    setRemote((last) => (last?.search === search && last.query === query ? last : null))
    if (!query || unavailable) {
      setSearching(false)
      return
    }
    const controller = new AbortController()
    setSearching(true)
    const timer = setTimeout(() => {
      search(query, controller.signal).then(
        (result) => {
          if (generation.current === mine) {
            setRemote({ search, query, ...result, failed: false })
            setSearching(false)
          }
        },
        () => {
          if (generation.current === mine) {
            setRemote({ search, query, results: [], exact: null, failed: true })
            setSearching(false)
          }
        },
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [input, search, unavailable, checkedAt])

  const query = input.trim()
  const current = remote?.search === search && remote.query === query ? remote : null
  const matches = useMemo<ReferenceMatch[]>(() => {
    const merged = new Map(candidates.map((record) => [record.pk, record]))
    for (const record of current?.results ?? []) {
      merged.set(record.pk, record)
    }
    // The ID is looked up after both lists are read, so its answer is the newest.
    if (current?.absent) {
      merged.delete(current.absent)
    }
    const exact = current?.exact ?? null
    if (exact) {
      merged.delete(exact.pk)
    }
    const ranked = rankReferences(
      [...merged.values()].map((record) => ({ ...record, secondary: secondary(record) })),
      query,
    )
    return [
      ...(exact ? [{ record: exact, tier: 'detail' as const }] : []),
      ...ranked.map(({ record, tier }) => ({ record: merged.get(record.pk)!, tier })),
    ]
  }, [candidates, query, current])

  return {
    matches,
    searching,
    searchFailed: current?.failed ?? false,
    /** InvenTree has answered for the text typed now. */
    searched: current !== null && !current.failed,
    /** The exact ID typed, once InvenTree says it has no such record to offer. */
    absent: current?.absent,
  }
}
