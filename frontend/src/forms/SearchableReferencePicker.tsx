import { useEffect, useMemo, useRef, useState } from 'react'

import type { CatalogueCoverageDto, CatalogueRecordDto } from '@invimport/contracts'

import { rankReferences, type RankTier } from '#/capture/reference-rank'

import { SearchablePicker } from './SearchablePicker'

export type PickerSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<{ results: readonly CatalogueRecordDto[]; exact: CatalogueRecordDto | null }>
export type PickerValue = { pk: string; label: string }

type Option =
  | { kind: 'record'; record: CatalogueRecordDto; tier: RankTier | 'detail' }
  | { kind: 'selected'; value: PickerValue }
  | { kind: 'create'; name: string }

type Props = {
  label: string
  /** Plural noun for coverage and empty-state text, e.g. `suppliers`. */
  noun?: string
  value: PickerValue | null
  candidates: readonly CatalogueRecordDto[]
  coverage: CatalogueCoverageDto | null
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  search: PickerSearch
  onChange: (record: CatalogueRecordDto) => void
  onCreate?: (name: string) => void
  onMenuOpen?: () => void
  onMenuClose?: () => void
  createLabel?: string
  disabled?: boolean
  disabledReason?: string
}

const SEARCH_DEBOUNCE_MS = 250

function secondary(record: CatalogueRecordDto) {
  return record.kind === 'location' ? [record.path, record.description] : [record.description]
}

function optionLabel(option: Option) {
  if (option.kind === 'create') {
    return option.name
  }
  if (option.kind === 'selected') {
    return `${option.value.label} · #${option.value.pk}`
  }
  const { record } = option
  const path = record.kind === 'location' && record.path ? ` · ${record.path}` : ''
  return `${record.name} · #${record.pk}${path}${option.tier === 'detail' ? ' · Exact ID' : ''}`
}

const optionKey = (option: Option) =>
  option.kind === 'create'
    ? 'create'
    : option.kind === 'selected'
      ? `selected:${option.value.pk}`
      : `${option.record.kind}:${option.record.pk}`

/**
 * One searchable InvenTree record for supplier, Default location and parent location, on
 * `SearchablePicker`. The scored list is final, so typo matches survive.
 */
export function SearchableReferencePicker({
  label,
  noun = `${label.toLowerCase()}s`,
  value,
  candidates,
  coverage,
  status,
  search,
  onChange,
  onCreate,
  onMenuOpen,
  onMenuClose,
  createLabel = 'New',
  disabled = false,
  disabledReason,
}: Props) {
  const [input, setInput] = useState('')
  const [remote, setRemote] = useState<{
    search: PickerSearch
    query: string
    results: readonly CatalogueRecordDto[]
    exact: CatalogueRecordDto | null
    failed: boolean
  } | null>(null)
  const [searching, setSearching] = useState(false)
  const generation = useRef(0)

  useEffect(() => {
    const query = input.trim()
    const mine = ++generation.current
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
  }, [input, search, status])

  const options = useMemo<Option[]>(() => {
    const query = input.trim()
    const current = remote?.search === search && remote.query === query ? remote : null
    const merged = new Map(candidates.map((record) => [record.pk, record]))
    for (const record of current?.results ?? []) {
      merged.set(record.pk, record)
    }
    const exact = current?.exact ?? null
    if (exact) {
      merged.delete(exact.pk)
    }
    const ranked = rankReferences(
      [...merged.values()].map((record) => ({ ...record, secondary: secondary(record) })),
      query,
    )
    const list: Option[] = [
      ...(exact ? [{ kind: 'record' as const, record: exact, tier: 'detail' as const }] : []),
      ...ranked.map(({ record, tier }) => ({
        kind: 'record' as const,
        record: merged.get(record.pk)!,
        tier,
      })),
    ]
    if (onCreate && query && !/^\d+$/.test(query)) {
      list.push({ kind: 'create', name: query })
    }
    return list
  }, [candidates, input, onCreate, remote, search])

  const searchFailed =
    remote?.search === search && remote.failed === true && remote.query === input.trim()
  const truncated = coverage?.truncated
    ? `Suggestions use ${coverage.loaded.toLocaleString('en')} of ${coverage.total.toLocaleString('en')} ${noun}. Refine the search or enter an exact ID.`
    : ''
  const statusText =
    status === 'unavailable'
      ? `${label} search unavailable. The current selection is kept; no empty catalogue is assumed.`
      : disabled && disabledReason
        ? disabledReason
        : searchFailed
          ? `${label} search unavailable for this query; suggestions use only the loaded ${noun}.`
          : truncated

  return (
    <SearchablePicker<Option>
      label={label}
      status={statusText}
      options={options}
      value={value ? { kind: 'selected', value } : null}
      inputValue={input}
      onInputChange={setInput}
      onChange={(option) => {
        if (option.kind === 'create') {
          onCreate?.(option.name)
        } else if (option.kind === 'record') {
          onChange(option.record)
        }
      }}
      getOptionLabel={(option) =>
        option.kind === 'create' ? `${createLabel} “${option.name}”` : optionLabel(option)
      }
      getOptionValue={optionKey}
      disabled={disabled}
      loading={status === 'loading' || searching}
      onMenuOpen={onMenuOpen}
      onMenuClose={onMenuClose}
      loadingMessage={() => `Searching ${noun}…`}
      noOptionsMessage={() =>
        status === 'unavailable'
          ? `${label} search unavailable`
          : searchFailed
            ? `${label} search unavailable; no matches in the loaded ${noun}`
            : input.trim()
              ? `No matches in the loaded ${noun}`
              : `No ${noun} loaded`
      }
      placeholder={`Search ${noun} by name or ID`}
    />
  )
}
