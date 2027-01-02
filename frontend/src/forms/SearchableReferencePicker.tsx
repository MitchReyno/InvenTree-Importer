import { useMemo, useState } from 'react'
import type { CatalogueCoverageDto, CatalogueRecordDto } from '@invimport/contracts'
import type { CatalogueCheck } from '#/catalogue/check'
import { SearchablePicker } from './SearchablePicker'
import {
  coverageText,
  useReferenceMatches,
  type PickerSearch,
  type ReferenceMatch,
} from './useReferenceMatches'

export type PickerValue = { pk: string; label: string }

type Option =
  | ({ kind: 'record' } & ReferenceMatch)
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
  /** When the open menu's records were last read from InvenTree, and how that read stands. */
  check?: CatalogueCheck
  onChange: (record: CatalogueRecordDto) => void
  onCreate?: (name: string) => void
  onMenuOpen?: () => void
  onMenuClose?: () => void
  createLabel?: string
  disabled?: boolean
  disabledReason?: string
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
  check,
  onChange,
  onCreate,
  onMenuOpen,
  onMenuClose,
  createLabel = 'New',
  disabled = false,
  disabledReason,
}: Props) {
  const [input, setInput] = useState('')
  const { matches, searching, searchFailed, searched } = useReferenceMatches({
    input,
    candidates,
    status,
    search,
    check,
  })

  const options = useMemo<Option[]>(() => {
    const query = input.trim()
    const listed: Option[] = matches.map((match) => ({ kind: 'record', ...match }))
    if (!onCreate || !query || /^\d+$/.test(query)) {
      return listed
    }

    // A record that shows nothing of what was typed doesn't take the highlight from the new one.
    const unseen = (option: Option) => option.kind === 'record' && option.tier === 'unseen'

    return [
      ...listed.filter((option) => !unseen(option)),
      { kind: 'create', name: query },
      ...listed.filter(unseen),
    ]
  }, [input, matches, onCreate])

  // A search InvenTree answered stands, even where the list loaded beside it failed.
  const unavailable = status === 'unavailable' && !searched
  const statusText = unavailable
    ? `${label} search unavailable. The current selection is kept; no empty catalogue is assumed.`
    : disabled && disabledReason
      ? disabledReason
      : searchFailed
        ? `${label} search unavailable for this query; suggestions use only the loaded ${noun}.`
        : coverageText(coverage, noun)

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
      loading={status === 'loading' || searching || check?.standing === 'updating'}
      check={check}
      onMenuOpen={onMenuOpen}
      onMenuClose={onMenuClose}
      loadingMessage={() => `Searching ${noun}…`}
      noOptionsMessage={() =>
        unavailable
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
