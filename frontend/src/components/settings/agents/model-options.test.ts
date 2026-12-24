import { describe, expect, it } from 'vitest'
import type { AgentModelCatalogDto } from '@invimport/contracts'
import { catalogViews, type CatalogReads, type CatalogViews } from '#/agents/model-catalog'
import { builtinCatalog, catalogModel, modelCatalog, providerCatalog } from '#/test/model-catalog'
import {
  chosenOption,
  menuRows,
  modelMenu,
  modelOptionText,
  olderCount,
  readLabel,
  type MenuInput,
  type MenuLive,
} from './model-options'

const NOW = new Date(2026, 10, 26, 10, 0).getTime()
/** No read time, so the rows say nothing of when a list was read. */
const NEVER = null

const MODELS = [
  catalogModel('claude-opus-5-5', 'Opus 5.5'),
  catalogModel('claude-opus-4-8', 'Opus 4.8', { older: true }),
  catalogModel('claude-sonnet-4-6', 'Sonnet 4.6', { older: true, usable: false }),
]
const CODEX = [catalogModel('gpt-6.2-sol', 'GPT-6.2-Sol')]
const LISTED = modelCatalog({
  claude: providerCatalog(MODELS, { read_at: NEVER }),
  codex: providerCatalog(CODEX, { read_at: NEVER }),
})
const CLOSED = { claude: false, codex: false }

/** The menu's rows as text, each group's under its label. */
function shown(
  change: Partial<MenuInput> = {},
  catalogs: CatalogViews = catalogViews(LISTED, true),
) {
  const input: MenuInput = {
    providers: ['claude'],
    selectable: { claude: true, codex: true },
    catalogs,
    value: null,
    query: '',
    olderOpen: CLOSED,
    rows: menuRows(),
    now: NOW,
    ...change,
  }
  const live: MenuLive = input

  return modelMenu(input).map((item) =>
    'options' in item
      ? { [item.label ?? '']: item.options.map((option) => modelOptionText(option, live)) }
      : modelOptionText(item, live),
  )
}

const claudeAs = (claude: AgentModelCatalogDto['claude'], reads?: CatalogReads) =>
  catalogViews(modelCatalog({ claude }), true, undefined, reads)

describe('modelMenu', () => {
  it('says when the list was read', () => {
    const read_at = new Date(NOW - 5 * 60_000).toISOString()
    const claude = providerCatalog([MODELS[0]], { read_at })

    expect(shown({}, claudeAs(claude))).toEqual([
      {
        Claude: ['Opus 5.5 claude-opus-5-5', expect.stringMatching(/^Read today .+ · Read again$/)],
      },
    ])
  })

  it('lists the current models, with the older ones behind their toggle', () => {
    expect(shown()).toEqual([
      { Claude: ['Opus 5.5 claude-opus-5-5', 'Older models (2)', 'Read again'] },
    ])
    expect(shown({ olderOpen: { ...CLOSED, claude: true } })).toEqual([
      {
        Claude: [
          'Opus 5.5 claude-opus-5-5',
          'Hide older models',
          'Opus 4.8 claude-opus-4-8',
          'Sonnet 4.6 claude-sonnet-4-6 Key can’t use',
          'Read again',
        ],
      },
    ])
  })

  it('finds by name, ID or provider, and offers a typed ID to each provider', () => {
    const both = { providers: ['claude', 'codex'] as const, fallback: 'Default · Opus 5.5' }

    expect(shown({ ...both, query: 'SOL' })).toEqual([
      { Codex: ['GPT-6.2-Sol gpt-6.2-sol'] },
      'Use “SOL” with Claude',
      'Use “SOL” with Codex',
    ])
    expect(shown({ ...both, query: 'defa' })[0]).toBe('Default · Opus 5.5')
    expect(shown({ query: 'claude' })[0]).toEqual({
      Claude: ['Opus 5.5 claude-opus-5-5', 'Older models (2)'],
    })
    expect(shown({ query: 'a model' })).toEqual([
      '“a model” isn’t a model ID: use letters, digits and . _ : / -',
    ])
  })

  it('offers no typed ID that is listed, chosen or for a provider that is off', () => {
    const value = { provider: 'claude', model: 'my-model' } as const
    const off = { claude: false, codex: false }

    expect(shown({ query: 'claude-opus-4-8' })).toEqual([{ Claude: ['Older models (1)'] }])
    expect(JSON.stringify(shown({ query: 'my-model', value }))).not.toContain('Use “my-model”')
    expect(shown({ query: 'my-model', selectable: off })).toEqual([])
    expect(shown({ query: 'a model', selectable: off })).toEqual([])
    expect(shown({ selectable: off })).toEqual([
      { 'Claude · Turn Claude on to use its models': expect.any(Array) },
    ])
  })

  it('keeps a saved model the list lacks: first when that is a warning, else in its group', () => {
    const value = { provider: 'claude', model: 'claude-gone' } as const

    expect(shown({ value })[0]).toEqual({ 'Saved, not offered': ['claude-gone'] })
    const unsure = claudeAs(builtinCatalog(MODELS))
    expect(shown({ value }, unsure)).toEqual([
      {
        Claude: [
          'Built-in list, may be out of date',
          'Try again',
          'Opus 5.5 claude-opus-5-5',
          'claude-gone',
          'Older models (2)',
        ],
      },
    ])
  })

  it('shows only that a first read runs, and the saved model by its ID', () => {
    const reading = claudeAs(builtinCatalog(MODELS, { state: 'reading' }))
    const value = { provider: 'claude', model: 'claude-opus-5-5' } as const

    expect(shown({ value }, reading)).toEqual([
      { Claude: ['Reading Claude’s models…', 'claude-opus-5-5'] },
    ])
    expect(
      olderCount('claude', { catalogs: reading, query: '', olderOpen: CLOSED, now: NOW }),
    ).toBe(0)
  })

  it('says how a list stands when it is not the current one', () => {
    const notes = (fields: Parameters<typeof providerCatalog>[1]) =>
      Object.values(
        shown({}, claudeAs(providerCatalog([MODELS[0]], { read_at: NEVER, ...fields })))[0],
      )[0]

    expect(notes({ state: 'failed' })).toEqual([
      'Couldn’t read Claude’s models just now.',
      'Try again',
      'Opus 5.5 claude-opus-5-5',
    ])
    expect(notes({ state: 'stale_sign_in' })).toEqual([
      'From an earlier sign-in.',
      'Opus 5.5 claude-opus-5-5',
      'Read again',
    ])
    expect(notes({ builtin: true, state: 'not_listed', failure: 'not_listed' })).toEqual([
      'Claude doesn’t list models for a setup token. Type an exact ID to use another model.',
      'Opus 5.5 claude-opus-5-5',
      'Read again',
    ])
  })

  it('says what an unsaved credential makes of the list', () => {
    const [claude] = [catalogViews(LISTED, true).claude]

    const drafted = (draft: CatalogViews['claude']['draft']) =>
      shown({}, { ...catalogViews(LISTED, true), claude: { ...claude, draft } })[0]

    expect(drafted({ kind: 'checked', credential: 'key' })).toEqual({
      Claude: ['Read when the key was checked.', 'Opus 5.5 claude-opus-5-5', 'Older models (2)'],
    })
    expect(drafted({ kind: 'after_save', method: 'API key' })).toEqual({
      Claude: [
        'The list for the API key is read after you save.',
        'Opus 5.5 claude-opus-5-5',
        'Older models (2)',
        'Read again',
      ],
    })
  })

  it('keeps a row that was acted on, though the search no longer matches it', () => {
    const rows = menuRows()
    rows.acted.claude.read = true
    rows.acted.claude.older = true

    expect(shown({ query: 'opus-5-5', rows })[0]).toEqual({
      Claude: ['Opus 5.5 claude-opus-5-5', 'No older models', 'Read again'],
    })
    expect(shown({ query: 'opus-5-5' })[0]).toEqual({ Claude: ['Opus 5.5 claude-opus-5-5'] })
  })
})

describe('reading a list again', () => {
  const reads = (change: Partial<CatalogReads>): CatalogReads => ({
    asked: CLOSED,
    overdue: CLOSED,
    refused: { claude: null, codex: null },
    ...change,
  })

  it('does nothing while a read runs, and says why one did not start', () => {
    const listed = providerCatalog([MODELS[0]], { read_at: NEVER })
    const asked = claudeAs(listed, reads({ asked: { claude: true, codex: false } }))
    const refused = claudeAs(listed, reads({ refused: { claude: 'Agents are off.', codex: null } }))
    const live = { catalogs: asked, query: '', olderOpen: CLOSED, now: NOW }

    expect(readLabel('claude', live)).toEqual({ action: 'Reading…', busy: true, readAt: null })
    expect(shown({}, refused)).toEqual([
      { Claude: ['Opus 5.5 claude-opus-5-5', 'Agents are off.', 'Read again'] },
    ])
  })

  it('says when the list was read, unless a note above it does', () => {
    const read_at = new Date(2026, 10, 26, 9, 12).toISOString()

    const label = (fields: Parameters<typeof providerCatalog>[1]) => {
      const catalogs = claudeAs(providerCatalog(MODELS, { read_at, ...fields }))

      return readLabel('claude', { catalogs, query: '', olderOpen: CLOSED, now: NOW })
    }

    expect(label({}).readAt).toMatch(/^today .*12/)
    expect(label({ state: 'failed' })).toEqual({ action: 'Try again', busy: false, readAt: null })
  })
})

describe('chosenOption', () => {
  it('names the model from the list, and says when a key can’t use it', () => {
    const { claude } = catalogViews(LISTED, true)

    expect(chosenOption(claude, { provider: 'claude', model: 'claude-sonnet-4-6' })).toEqual({
      kind: 'model',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      name: 'Sonnet 4.6',
      unusable: true,
    })
    expect(chosenOption(claude, { provider: 'claude', model: 'claude-gone' })).toMatchObject({
      name: 'claude-gone',
      unusable: false,
    })
  })
})
