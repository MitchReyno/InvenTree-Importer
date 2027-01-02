import { useEffect, useMemo, useRef, useState } from 'react'
import type { CatalogueCoverageDto, CatalogueRecordDto } from '@invimport/contracts'
import { normalizeReferenceText, rankReferences, type RankTier } from '#/capture/reference-rank'
import type { CatalogueCheck } from '#/catalogue/check'

export type PickerSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<{
  results: readonly CatalogueRecordDto[]
  exact: CatalogueRecordDto | null
  /** The exact ID typed, when InvenTree has no such record a picker can offer. */
  absent?: string
}>

/**
 * An InvenTree record a picker offers. `detail` marks one found by the exact ID typed, and `unseen`
 * one InvenTree matched by something its record here doesn't hold.
 */
export type ReferenceMatch = { record: CatalogueRecordDto; tier: RankTier | 'detail' | 'unseen' }

const SEARCH_DEBOUNCE_MS = 250

function secondary(record: CatalogueRecordDto) {
  if (record.kind === 'part') {
    return [record.ipn, record.description]
  }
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
  /** `unavailable` asks nothing: InvenTree couldn't be read, or there is none to read. */
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  search: PickerSearch
  /** The open menu's last read: a newer one, or a hint since, means the typed search is asked again. */
  check?: CatalogueCheck
}

type Answer = {
  results: readonly CatalogueRecordDto[]
  exact: CatalogueRecordDto | null
  absent?: string
  failed: boolean
}

type Remote = Answer & {
  search: PickerSearch
  query: string
  /** What was known of InvenTree when it was asked. */
  asOf: string
}

/**
 * The InvenTree records matching a picker's typed text: the loaded candidates and a debounced
 * search of InvenTree, ranked together. An answer for text since replaced is dropped. One that a
 * change may have overtaken is shown until the search is answered again, but finds nothing absent.
 */
export function useReferenceMatches({ input, candidates, status, search, check }: Asked) {
  const unavailable = status === 'unavailable'
  const [remote, setRemote] = useState<Remote | null>(null)
  const [searching, setSearching] = useState(false)
  const query = input.trim()
  const known = `${check?.at ?? ''}:${check?.hint ?? ''}`
  const latest = useRef(known)
  const askAgain = useRef<(() => void) | null>(null)

  useEffect(() => {
    // An answer lasts while its text does, so it isn't taken for one to the same text typed later.
    setRemote((last) => (last?.search === search && last.query === query ? last : null))
    if (!query || unavailable) {
      setSearching(false)
      return
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let asking = false

    function ask() {
      // One under way is let finish, then asked again: steady changes would otherwise starve it.
      if (asking) {
        return
      }
      asking = true
      setSearching(true)
      timer = setTimeout(() => {
        const asOf = latest.current

        const settle = (answer: Answer) => {
          if (controller.signal.aborted) {
            return
          }
          asking = false
          setRemote({ search, query, asOf, ...answer })
          if (latest.current === asOf) {
            setSearching(false)
          } else {
            ask()
          }
        }

        search(query, controller.signal).then(
          (result) => settle({ ...result, failed: false }),
          () => settle({ results: [], exact: null, failed: true }),
        )
      }, SEARCH_DEBOUNCE_MS)
    }

    askAgain.current = ask
    ask()

    return () => {
      askAgain.current = null
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, search, unavailable])

  useEffect(() => {
    if (latest.current !== known) {
      latest.current = known
      askAgain.current?.()
    }
  }, [known])

  const current = remote?.search === search && remote.query === query ? remote : null
  const answered = current !== null && !current.failed && current.asOf === known
  const absent = answered ? current.absent : undefined
  const matches = useMemo<ReferenceMatch[]>(() => {
    const merged = new Map(candidates.map((record) => [record.pk, record]))
    for (const record of current?.results ?? []) {
      merged.set(record.pk, record)
    }
    // The ID is looked up after both lists are read, so its answer is the newest.
    if (absent) {
      merged.delete(absent)
    }
    const exact = current?.exact ?? null
    if (exact) {
      merged.delete(exact.pk)
    }
    const ranked = rankReferences(
      [...merged.values()].map((record) => ({ ...record, secondary: secondary(record) })),
      query,
    )
    // InvenTree also matches what a record here leaves out, such as an MPN or a tag. What it found
    // comes before near spellings that only the list loaded earlier has.
    const shown = new Set(ranked.map(({ record }) => record.pk))
    const results = current?.results ?? []
    // A number typed for other kinds is an ID, and nothing else is offered in its place.
    const byId = /^\d+$/.test(query)
    const typed = normalizeReferenceText(query)
    const coded = typed
      ? candidates.filter(
          (record) => record.kind === 'part' && normalizeReferenceText(record.ipn) === typed,
        )
      : []
    const others = [
      ...new Map([...coded, ...results].map((record) => [record.pk, record])).values(),
    ].filter(({ kind, pk }) => merged.has(pk) && !shown.has(pk) && (kind === 'part' || !byId))
    const answers = new Set(results.map(({ pk }) => pk))

    const guessed = ({ record, tier }: (typeof ranked)[number]) =>
      tier === 'fuzzy' && !answers.has(record.pk)

    const asMatch = ({ record, tier }: (typeof ranked)[number]) => ({
      record: merged.get(record.pk)!,
      tier,
    })

    return [
      ...(exact ? [{ record: exact, tier: 'detail' as const }] : []),
      ...ranked.filter((match) => !guessed(match)).map(asMatch),
      ...others.map((record) => ({ record, tier: 'unseen' as const })),
      ...ranked.filter(guessed).map(asMatch),
    ]
  }, [candidates, query, current, absent])

  return {
    matches,
    searching,
    searchFailed: current?.failed ?? false,
    /** InvenTree has answered for the text typed now. */
    searched: answered,
    /** The exact ID typed, once InvenTree says it has no such record to offer. */
    absent,
  }
}
