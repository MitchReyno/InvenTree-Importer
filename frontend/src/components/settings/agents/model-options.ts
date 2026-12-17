import type { GroupBase } from 'react-select'
import type { AgentCatalogModelDto, AgentProviderId } from '@invimport/contracts'
import { eventTimeText } from '#/components/ui'
import {
  findModel,
  inSentence,
  listRead,
  modelName,
  notOffered,
  type CatalogViews,
  type ProviderCatalogView,
} from '#/agents/model-catalog'
import { MODEL_ID, PROVIDER_LABEL } from './provider-form'

/** A provider and one of its models; the model may be an exact ID that isn't listed. */
export type ModelChoice = { provider: AgentProviderId; model: string }

/**
 * What a model picker's menu holds. Notes say how the list stands and pick nothing; reading the
 * list again and the older group's toggle act within the menu. Those two hold only what names
 * them, and say what they do from `MenuLive`, so the menu keeps its place on one when it acts.
 * The rule: a row that acts in the menu stays in it, as the same object, while the menu is open.
 */
export type ModelOption =
  | { kind: 'default'; label: string }
  | {
      kind: 'model'
      provider: AgentProviderId
      model: string
      name: string
      /** An API key's list says this key can't use it. */
      unusable: boolean
    }
  | { kind: 'note'; provider: AgentProviderId; text: string; tone: 'warn' | 'quiet' | 'reading' }
  | { kind: 'read'; provider: AgentProviderId }
  | { kind: 'older'; provider: AgentProviderId; count: number }
  | { kind: 'exact'; provider: AgentProviderId; model: string }
  | { kind: 'invalid'; model: string }

export type ModelOptions = (ModelOption | GroupBase<ModelOption>)[]

/** What the menu's own actions say now: each list, which older groups are open, and the time. */
export type MenuLive = {
  catalogs: CatalogViews
  olderOpen: Record<AgentProviderId, boolean>
  now: number
}

/**
 * What reading a provider's list again says now: Read again or Try again, Reading… while a read
 * runs, when it does nothing, and when the list shown was read where no note above says so.
 */
export function readLabel(provider: AgentProviderId, live: MenuLive) {
  const view = live.catalogs[provider]
  const read = listRead(view)
  const action = read.busy ? ('Reading…' as const) : read.name
  if (notesOfferRead(view) || view.builtin || !view.readAt) {
    return { action, busy: read.busy, readAt: null }
  }
  const shownAt = eventTimeText(view.readAt, live.now)

  return { action, busy: read.busy, readAt: shownAt ? inSentence(shownAt) : null }
}

/** The accessible text of an option, which its drawing below matches word for word. */
export function modelOptionText(option: ModelOption, live: MenuLive) {
  switch (option.kind) {
    case 'default':
      return option.label
    case 'model': {
      const id = option.name === option.model ? '' : ` ${option.model}`
      return `${option.name}${id}${option.unusable ? ' Key can’t use' : ''}`
    }
    case 'note':
      return option.text
    case 'read': {
      const read = readLabel(option.provider, live)
      return read.readAt ? `Read ${read.readAt} · ${read.action}` : read.action
    }
    case 'older':
      return live.olderOpen[option.provider]
        ? 'Hide older models'
        : `Older models (${option.count})`
    case 'exact':
      return `Use “${option.model}” with ${PROVIDER_LABEL[option.provider]}`
    case 'invalid':
      return `“${option.model}” isn’t a model ID: use letters, digits and . _ : / -`
  }
}

export function offReason(provider: AgentProviderId) {
  return `Turn ${PROVIDER_LABEL[provider]} on to use its models`
}

function matches(text: string, query: string) {
  return text.toLowerCase().includes(query.toLowerCase())
}

function modelOption(provider: AgentProviderId, model: AgentCatalogModelDto): ModelOption {
  return {
    kind: 'model',
    provider,
    model: model.id,
    name: model.name,
    unusable: model.usable === false,
  }
}

/** The chosen model's option, named from the list where it can be. */
export function chosenOption(view: ProviderCatalogView, choice: ModelChoice): ModelOption {
  const listed = findModel(view, choice.model)
  return {
    kind: 'model',
    provider: choice.provider,
    model: choice.model,
    name: modelName(view, choice.model),
    unusable: listed?.usable === false,
  }
}

/** Whether a note in the provider's group already offers to read its list again. */
function notesOfferRead(view: ProviderCatalogView) {
  if (view.notListed) {
    return false
  }

  return view.builtin || view.state === 'failed'
}

/**
 * How the provider's list stands, said inside it: read failed, built-in, not listed for this
 * sign-in, or from an earlier sign-in. A list that may be out of date offers Try again under its
 * note; `notesOfferRead` says which.
 */
function stateNotes(view: ProviderCatalogView, now: number): ModelOption[] {
  const provider = view.provider
  const name = PROVIDER_LABEL[provider]
  const shownAt = view.readAt ? eventTimeText(view.readAt, now) : null
  if (view.notListed) {
    const text = `${name} doesn’t list models for a setup token. Type an exact ID to use another model.`
    return [{ kind: 'note', provider, text, tone: 'quiet' }]
  }
  if (view.builtin) {
    return [
      { kind: 'note', provider, text: 'Built-in list, may be out of date', tone: 'warn' },
      { kind: 'read', provider },
    ]
  }
  switch (view.state) {
    case 'failed':
      return [
        {
          kind: 'note',
          provider,
          tone: 'warn',
          text: `Couldn’t read ${name}’s models just now.${shownAt ? ` Showing the list from ${inSentence(shownAt)}.` : ''}`,
        },
        { kind: 'read', provider },
      ]
    case 'stale_sign_in':
      return [
        {
          kind: 'note',
          provider,
          tone: 'quiet',
          text: `From an earlier sign-in${shownAt ? `, read ${inSentence(shownAt)}` : ''}.`,
        },
      ]
    case 'current':
    case 'reading':
    case 'never_read':
    case 'not_listed':
    case 'unavailable':
      return []
  }
}

type GroupInput = {
  view: ProviderCatalogView
  query: string
  /** The current choice, when it is this provider's. */
  chosen: ModelChoice | null
  olderOpen: boolean
  /** Reading again was chosen in this open menu, so its row stays whatever the list does next. */
  readKept: boolean
  now: number
}

/**
 * One provider's group: how its list stands, its current models, a saved model the list doesn't
 * hold (unless the list is one that warns of it), the older models folded behind a toggle, then a
 * footer to read the list again where no note offers it. While the first read runs it holds only
 * that note and the saved model.
 */
function providerGroup({ view, query, chosen, olderOpen, readKept, now }: GroupInput) {
  const provider = view.provider
  // The row the picker's place is on never leaves under it: a second Enter lands on it again.
  const keptRead: ModelOption[] = readKept ? [{ kind: 'read', provider }] : []

  const found = (model: AgentCatalogModelDto) =>
    !query ||
    matches(model.name, query) ||
    matches(model.id, query) ||
    matches(PROVIDER_LABEL[provider], query)

  const unlisted = chosen && chosen.model && !findModel(view, chosen.model) ? chosen : null
  const keptUnlisted =
    unlisted && !notOffered(view, unlisted.model) && (!query || matches(unlisted.model, query))
  const savedOption = keptUnlisted ? [chosenOption(view, unlisted)] : []

  if (view.waiting) {
    const reading: ModelOption = {
      kind: 'note',
      provider,
      tone: 'reading',
      text: `Reading ${PROVIDER_LABEL[provider]}’s models…`,
    }
    const saved = chosen?.model && (!query || matches(chosen.model, query))
    return saved ? [reading, chosenOption(view, chosen), ...keptRead] : [reading, ...keptRead]
  }

  const current = view.models.filter((model) => !model.older && found(model))
  const older = view.models.filter((model) => model.older && found(model))
  const options: ModelOption[] = [
    ...current.map((model) => modelOption(provider, model)),
    ...savedOption,
  ]
  if (older.length > 0) {
    options.push({ kind: 'older', provider, count: older.length })
    if (olderOpen) {
      options.push(...older.map((model) => modelOption(provider, model)))
    }
  }

  // How the list stands, and Try again, stay in view whatever the search matches.
  const notes = stateNotes(view, now)
  if (notesOfferRead(view)) {
    return [...notes, ...options]
  }
  // The footer ends the whole list; a search shows only what it matches.
  if (query) {
    return [...notes, ...options, ...keptRead]
  }

  return [...notes, ...options, { kind: 'read', provider } satisfies ModelOption]
}

/** Whether `query` is a model ID some provider's group already lists. */
function listedAnywhere(
  query: string,
  providers: readonly AgentProviderId[],
  catalogs: CatalogViews,
) {
  // While a first read runs its group lists none of the built-in models, so none counts.
  return providers.some(
    (provider) => !catalogs[provider].waiting && findModel(catalogs[provider], query),
  )
}

/** The exact-ID options for a typed query, when it names no model this picker lists. */
function exactOptions(
  query: string,
  providers: readonly AgentProviderId[],
  selectable: Record<AgentProviderId, boolean>,
  catalogs: CatalogViews,
  value: ModelChoice | null,
): ModelOption[] {
  // A listed model is picked from its own group, never offered again as a typed ID.
  if (listedAnywhere(query, providers, catalogs) || value?.model === query) {
    return []
  }
  const offered = providers.filter((provider) => selectable[provider])
  if (offered.length === 0) {
    return []
  }
  if (!MODEL_ID.test(query)) {
    return [{ kind: 'invalid', model: query }]
  }

  return offered.map((provider) => ({ kind: 'exact', provider, model: query }))
}

export type MenuInput = {
  providers: readonly AgentProviderId[]
  selectable: Record<AgentProviderId, boolean>
  catalogs: CatalogViews
  value: ModelChoice | null
  fallback?: string
  query: string
  olderOpen: Record<AgentProviderId, boolean>
  /** The providers whose read row was acted on while this menu has been open. */
  readKept: Record<AgentProviderId, boolean>
  now: number
}

/**
 * The menu: a saved model the current list no longer offers first, then Default, each provider's
 * group, and a typed exact ID once per provider that can be picked.
 */
export function modelMenu({
  providers,
  selectable,
  catalogs,
  value,
  fallback,
  query,
  olderOpen,
  readKept,
  now,
}: MenuInput): ModelOptions {
  const list: ModelOptions = []
  if (value && notOffered(catalogs[value.provider], value.model)) {
    list.push({
      label: 'Saved, not offered',
      options: [chosenOption(catalogs[value.provider], value)],
    })
  }
  // Default is found by its own name, not by the model it currently stands for.
  if (fallback && (!query || matches('Default', query))) {
    list.push({ kind: 'default', label: fallback })
  }
  for (const provider of providers) {
    const name = PROVIDER_LABEL[provider]
    const options = providerGroup({
      view: catalogs[provider],
      query,
      chosen: value?.provider === provider ? value : null,
      olderOpen: olderOpen[provider],
      readKept: readKept[provider],
      now,
    })
    if (options.length > 0) {
      list.push({
        label: selectable[provider] ? name : `${name} · ${offReason(provider)}`,
        options,
      })
    }
  }
  if (query) {
    list.push(...exactOptions(query, providers, selectable, catalogs, value))
  }

  return list.map((entry) =>
    'options' in entry ? { ...entry, options: entry.options.map(kept) } : kept(entry),
  )
}

const keptOptions = new Map<string, ModelOption>()
/** Past this the map starts over; a menu open then loses its place once, as react-select would. */
const KEPT_OPTIONS = 500

/**
 * The one object for an option of this content. A menu rebuilt around an option, as when a read
 * starts or a list lands, then holds the same object, and the picker keeps its place on it: a
 * second Enter doesn't land on whatever came first. Typed IDs change with each key and aren't kept.
 */
function kept(option: ModelOption) {
  if (option.kind === 'exact' || option.kind === 'invalid') {
    return option
  }
  const key = JSON.stringify(option)
  const same = keptOptions.get(key)
  if (same) {
    return same
  }
  if (keptOptions.size >= KEPT_OPTIONS) {
    keptOptions.clear()
  }
  keptOptions.set(key, option)

  return option
}
