import { useEffect, useMemo, useRef, useState } from 'react'
import type { CatalogueCoverageDto, CatalogueRecordDto } from '@invimport/contracts'
import { rankReferences, type RankTier } from '#/capture/reference-rank'

export type PickerSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<{ results: readonly CatalogueRecordDto[]; exact: CatalogueRecordDto | null }>

/** An InvenTree record a picker offers; `detail` marks one found by the exact ID typed. */
export type ReferenceMatch = { record: CatalogueRecordDto; tier: RankTier | 'detail' }

const SEARCH_DEBOUNCE_MS = 250

function secondary(record: CatalogueRecordDto) {
  return record.kind === 'supplier' ? [record.description] : [record.path, record.description]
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
}

/**
 * The InvenTree records matching a picker's typed text: the loaded candidates and a debounced
 * search of InvenTree, ranked together. An answer for text since replaced is dropped.
 */
export function useReferenceMatches({ input, candidates, status, search }: Asked) {
  const [remote, setRemote] = useState<{
    search: PickerSearch
    query: string
    results: readonly CatalogueRecordDto[]
    exact: CatalogueRecordDto | null
    failed: boolean
    /**
     * The records loaded when it came, so others are known to be newer. Null when a load was
     * running: that one was asked for earlier, and the text is searched again when it ends.
     */
    over: readonly CatalogueRecordDto[] | null
  } | null>(null)
  const loaded = useRef<readonly CatalogueRecordDto[] | null>(null)
  loaded.current = status === 'loading' ? null : candidates
  const [searching, setSearching] = useState(false)
  const generation = useRef(0)

  useEffect(() => {
    const query = input.trim()
    const mine = ++generation.current
    if (!query) {
      // As when the menu closes: by the next search the loaded records may be newer.
      setRemote(null)
    }
    if (!query || status === 'unavailable') {
      setSearching(false)
      return
    }
    const controller = new AbortController()
    setSearching(true)
    const timer = setTimeout(() => {
      search(query, controller.signal).then(
        (result) => {
          if (generation.current === mine) {
            setRemote({
              search,
              query,
              ...result,
              failed: false,
              over: loaded.current,
            })
            setSearching(false)
          }
        },
        () => {
          if (generation.current === mine) {
            setRemote({
              search,
              query,
              results: [],
              exact: null,
              failed: true,
              over: loaded.current,
            })
            setSearching(false)
          }
        },
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [input, search, status])

  const query = input.trim()
  const current = remote?.search === search && remote.query === query ? remote : null

  /** All InvenTree has answered for this text, matching or not, oldest first: a later one wins. */
  const answered = useMemo<CatalogueRecordDto[]>(() => {
    const found = [...(current?.results ?? []), ...(current?.exact ? [current.exact] : [])]
    return current?.over && current.over !== candidates
      ? [...found, ...candidates]
      : [...candidates, ...found]
  }, [candidates, current])

  const matches = useMemo<ReferenceMatch[]>(() => {
    const merged = new Map(answered.map((record) => [record.pk, record]))
    const exact = (current?.exact && merged.get(current.exact.pk)) ?? null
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
  }, [answered, current, query])

  return { matches, answered, searching, searchFailed: current?.failed ?? false }
}
