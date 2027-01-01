import type { GroupBase } from 'react-select'
import type { AgentCatalogModelDto, AgentProviderId } from '@invimport/contracts'
import { eventTimeText } from '#/components/ui'
import {
  findModel,
  afterSaveNote,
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
 * list again and the older group's toggle act within the menu. The rule for those two: a row
 * that acts in the menu stays in it, as the same object, while the menu is open, so the picker
 * keeps its place on it. Each is one object per provider for as long as a picker's search stands
 * (`MenuRows.actions`), says what it does from `MenuLive`, and once acted on is listed until the
 * search is set again (`MenuRows.acted`). Typing or closing sets the search, so both start over.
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
  | { kind: 'older'; provider: AgentProviderId }
  | { kind: 'exact'; provider: AgentProviderId; model: string }
  | { kind: 'invalid'; model: string }

export type ModelOptions = (ModelOption | GroupBase<ModelOption>)[]

type ActionKind = 'read' | 'older'

/** A picker's action rows for one search: the objects, and which were acted on. */
export type MenuRows = {
  actions: Record<AgentProviderId, Record<ActionKind, ModelOption>>
  acted: Record<AgentProviderId, Record<ActionKind, boolean>>
}

/** Fresh action rows, none acted on: new objects, so the picker's place starts at the top. */
export function menuRows(): MenuRows {
  return {
    actions: {
      claude: {
        read: { kind: 'read', provider: 'claude' },
        older: { kind: 'older', provider: 'claude' },
      },
      codex: {
        read: { kind: 'read', provider: 'codex' },
        older: { kind: 'older', provider: 'codex' },
      },
    },
    acted: { claude: { read: false, older: false }, codex: { read: false, older: false } },
  }
}

/** What the menu's own actions say now: each list, the search, the open older groups, the time. */
export type MenuLive = {
  catalogs: CatalogViews
  query: string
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

/** The row that reads the list again, under why the last read asked for here didn't start. */
function readRows(view: ProviderCatalogView, read: ModelOption): ModelOption[] {
  if (view.refused === null) {
    return [read]
  }

  return [{ kind: 'note', provider: view.provider, tone: 'warn', text: view.refused }, read]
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
    case 'older': {
      if (live.olderOpen[option.provider]) {
        return 'Hide older models'
      }
      const count = olderCount(option.provider, live)
      return count > 0 ? `Older models (${count})` : 'No older models'
    }
    case 'exact':
      return `Use “${option.model}” with ${PROVIDER_LABEL[option.provider]}`
    case 'invalid':
      return `“${option.model}” isn’t a model ID: use letters, digits and . _ : / -`
  }
}

/** How many older models the toggle would show; a kept toggle can have none left. */
export function olderCount(provider: AgentProviderId, live: MenuLive) {
  return olderModels(live.catalogs[provider], live.query).length
}

export function offReason(provider: AgentProviderId) {
  return `Turn ${PROVIDER_LABEL[provider]} on to use its models`
}

function matches(text: string, query: string) {
  return text.toLowerCase().includes(query.toLowerCase())
}

function found(view: ProviderCatalogView, model: AgentCatalogModelDto, query: string) {
  return (
    !query ||
    matches(model.name, query) ||
    matches(model.id, query) ||
    matches(PROVIDER_LABEL[view.provider], query)
  )
}

/** The older models the search matches; none while a first read shows no list. */
function olderModels(view: ProviderCatalogView, query: string) {
  return view.waiting ? [] : view.models.filter((model) => model.older && found(view, model, query))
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
function stateNotes(view: ProviderCatalogView, read: ModelOption, now: number): ModelOption[] {
  const notes = listNotes(view, read, now)
  if (view.draft?.kind !== 'after_save') {
    return notes
  }
  const waits = afterSaveOption(view, view.draft.method)
  const [first, ...rest] = notes

  return first?.kind === 'note' ? [first, waits, ...rest] : [waits, ...notes]
}

function afterSaveOption(view: ProviderCatalogView, method: string): ModelOption {
  return { kind: 'note', provider: view.provider, tone: 'quiet', text: afterSaveNote(method) }
}

function listNotes(view: ProviderCatalogView, read: ModelOption, now: number): ModelOption[] {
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
      ...readRows(view, read),
    ]
  }
  if (view.draft?.kind === 'checked') {
    const text = `Read when the ${view.draft.credential} was checked${shownAt ? `, ${inSentence(shownAt)}` : ''}.`
    return [{ kind: 'note', provider, tone: 'quiet', text }]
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
        ...readRows(view, read),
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
  /** This provider's action rows, and which were acted on: those stay whatever the list does. */
  actions: MenuRows['actions'][AgentProviderId]
  acted: MenuRows['acted'][AgentProviderId]
  now: number
}

/**
 * One provider's group: how its list stands, its current models, a saved model the list doesn't
 * hold (unless the list is one that warns of it), the older models folded behind a toggle, then a
 * footer to read the list again where no note offers it. While the first read runs it holds only
 * that note and the saved model.
 */
function providerGroup({ view, query, chosen, olderOpen, actions, acted, now }: GroupInput) {
  const provider = view.provider
  const { read, older: toggle } = actions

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
    return [
      reading,
      ...(view.draft?.kind === 'after_save' ? [afterSaveOption(view, view.draft.method)] : []),
      ...(saved ? [chosenOption(view, chosen)] : []),
      ...(acted.older ? [toggle] : []),
      ...(acted.read ? readRows(view, read) : []),
    ]
  }

  const current = view.models.filter((model) => !model.older && found(view, model, query))
  const older = olderModels(view, query)
  const options: ModelOption[] = [
    ...current.map((model) => modelOption(provider, model)),
    ...savedOption,
  ]
  if (older.length > 0 || acted.older) {
    // TODO(#1018): a search matching only older models puts the place on the open toggle.
    options.push(toggle)
    if (olderOpen) {
      options.push(...older.map((model) => modelOption(provider, model)))
    }
  }

  // How the list stands, and Try again, stay in view whatever the search matches.
  const notes = stateNotes(view, read, now)
  if (notesOfferRead(view) || !listRead(view).offered) {
    return [...notes, ...options]
  }
  // The footer ends the whole list; a search shows only what it matches.
  // TODO(#1019): a read row acted on under a note moves here, out of view in a long list.
  const footer = !query || acted.read

  return footer ? [...notes, ...options, ...readRows(view, read)] : [...notes, ...options]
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
  rows: MenuRows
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
  rows,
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
      actions: rows.actions[provider],
      acted: rows.acted[provider],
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

  return list
}
