import { useMemo, useState } from 'react'
import type { AgentProviderId } from '@invimport/contracts'
import { SearchablePicker } from '#/forms'
import { useMinute } from '#/components/ui'
import type { CatalogViews } from '#/agents/model-catalog'
import { ModelOptionLabel } from './ModelOptionLabel'
import {
  chosenOption,
  modelMenu,
  modelOptionText,
  menuRows,
  olderCount,
  readLabel,
  type MenuLive,
  type ModelChoice,
  type ModelOption,
} from './model-options'

export type { ModelChoice } from './model-options'

type Props = {
  label: string
  /** The providers listed, in order; a provider card's picker lists only its own. */
  providers: readonly AgentProviderId[]
  /** Which providers' models can be picked; the others show greyed with the reason. */
  selectable: Record<AgentProviderId, boolean>
  /** The current choice; null is Default, or nothing chosen yet where there is no Default. */
  value: ModelChoice | null
  /** The Default option's words, for a step that can follow the default provider. */
  fallback?: string
  /** Each provider's model list. */
  catalogs: CatalogViews
  /** Null picks Default. */
  onChange: (choice: ModelChoice | null) => void
  /** Read again or Try again, inside a list: reads that provider's list again. */
  onReadAgain: (provider: AgentProviderId) => void
  labelHidden?: boolean
  disabled?: boolean
}

const CLOSED = { claude: false, codex: false }

/**
 * One searchable model choice across providers, on the shared `SearchablePicker`: a saved model
 * the list no longer offers, Default, then each provider's models by name and exact ID with the
 * older ones folded, then a typed exact ID once per provider that can be picked. Picking a model
 * picks its provider.
 */
export function ModelPicker({
  label,
  providers,
  selectable,
  value,
  fallback,
  catalogs,
  onChange,
  onReadAgain,
  labelHidden = false,
  disabled = false,
}: Props) {
  const [input, setInput] = useState('')
  const [olderOpen, setOlderOpen] = useState(CLOSED)
  // The action rows of this search. The picker sets the search on every key and every close, so
  // they start over then: new objects, none kept.
  const [rows, setRows] = useState(menuRows)
  const now = useMinute()
  const single = providers.length === 1
  const query = input.trim()

  const options = useMemo(
    () =>
      modelMenu({
        providers,
        selectable,
        catalogs,
        value,
        fallback,
        query,
        olderOpen,
        rows,
        now,
      }),
    [providers, selectable, catalogs, value, fallback, query, olderOpen, rows, now],
  )

  const live: MenuLive = { catalogs, query, olderOpen, now }

  function keep(option: Extract<ModelOption, { kind: 'read' | 'older' }>) {
    setRows(({ actions, acted }) => ({
      actions,
      acted: { ...acted, [option.provider]: { ...acted[option.provider], [option.kind]: true } },
    }))
  }

  function pick(option: ModelOption) {
    switch (option.kind) {
      case 'default':
        onChange(null)
        return
      case 'model':
      case 'exact':
        onChange({ provider: option.provider, model: option.model })
        return
      case 'read':
        keep(option)
        onReadAgain(option.provider)
        return
      case 'older':
        keep(option)
        setOlderOpen((open) => ({ ...open, [option.provider]: !open[option.provider] }))
        return
      case 'note':
      case 'invalid':
        return
    }
  }

  function optionKey(option: ModelOption) {
    switch (option.kind) {
      case 'default':
      case 'invalid':
        return option.kind
      // A provider can have two notes.
      case 'note':
        return `${option.kind}:${option.provider}:${option.text}`
      case 'read':
      case 'older':
        return `${option.kind}:${option.provider}`
      case 'model':
      case 'exact':
        return `${option.kind}:${option.provider}:${option.model}`
    }
  }

  let shown: ModelOption | null = null
  if (value) {
    shown = chosenOption(catalogs[value.provider], value)
  } else if (fallback) {
    shown = { kind: 'default', label: fallback }
  }

  return (
    <SearchablePicker<ModelOption>
      label={label}
      labelHidden={labelHidden}
      options={options}
      value={shown}
      inputValue={input}
      onInputChange={(next) => {
        setInput(next)
        setRows(menuRows())
      }}
      onChange={pick}
      getOptionLabel={(option) => modelOptionText(option, live)}
      getOptionValue={optionKey}
      formatOptionLabel={(option, context) => (
        <ModelOptionLabel option={option} context={context} single={single} live={live} />
      )}
      keepsMenuOpen={(option) => option.kind === 'read' || option.kind === 'older'}
      isOptionDisabled={(option) =>
        option.kind === 'invalid' ||
        option.kind === 'note' ||
        (option.kind === 'read' && readLabel(option.provider, live).busy) ||
        (option.kind === 'older' &&
          !olderOpen[option.provider] &&
          olderCount(option.provider, live) === 0) ||
        (option.kind === 'model' && !selectable[option.provider])
      }
      disabled={disabled}
      noOptionsMessage={() => (query ? 'No models match' : 'No models')}
      placeholder={single ? 'Choose a model or type its exact ID' : 'Search models by name or ID'}
    />
  )
}
