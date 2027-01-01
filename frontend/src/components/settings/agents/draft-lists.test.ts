import { describe, expect, test } from 'vitest'
import { catalogLine, catalogViews, listRead } from '#/agents/model-catalog'
import { agentSettings } from '#/test/agent-settings'
import {
  builtinCatalog,
  catalogModel,
  CLAUDE_MODELS,
  CODEX_MODELS,
  modelCatalog,
  providerCatalog,
} from '#/test/model-catalog'
import { draftLists } from './draft-lists'
import { menuRows, modelMenu } from './model-options'
import { pageValues, type PageValues } from './page-draft'

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const
const CHECKED_AT = '2026-12-21T01:00:00.000Z'
const NOW = Date.parse('2026-12-21T01:05:00.000Z')
const LISTED = [catalogModel('claude-sonnet-5-5', 'Sonnet 5.5')]

function saved() {
  const { revision: _revision, ...settings } = agentSettings('3', claude)

  return settings
}

function hold(models: typeof LISTED | null) {
  return {
    kind: 'hold' as const,
    hold: {
      hold_id: 'c'.repeat(32),
      checked_at: CHECKED_AT,
      expires_at: '2026-12-21T02:00:00.000Z',
      model_count: 1,
      models,
    },
  }
}

const views = catalogViews(
  modelCatalog({
    claude: providerCatalog(CLAUDE_MODELS),
    codex: providerCatalog(CODEX_MODELS),
  }),
  true,
)

function lists(change: (values: PageValues) => void, expired: ReadonlySet<string> = new Set()) {
  const values = pageValues(saved())
  change(values)

  return draftLists(views, { values, saved: saved(), expired })
}

describe('draftLists', () => {
  test('an unchanged draft keeps every list as read', () => {
    expect(lists(() => undefined)).toEqual(views)
  })

  test('a held token whose check listed models shows that list, current, with no read offered', () => {
    const list = lists((values) => {
      values.credentials.claude.subscription = hold(LISTED)
    }).claude

    expect(list).toMatchObject({
      models: LISTED,
      state: 'current',
      warns: true,
      readAt: CHECKED_AT,
    })
    expect(list.draft).toEqual({ kind: 'checked', credential: 'token' })
    expect(listRead(list).offered).toBe(false)
    expect(catalogLine(list, NOW)).toMatch(/^1 model · read when the token was checked /)
  })

  test('a key checked after switching to API key says it was the key', () => {
    const list = lists((values) => {
      values.providers.claude.authentication = 'api_key'
      values.credentials.claude.api_key = hold(LISTED)
    }).claude

    expect(list.draft).toEqual({ kind: 'checked', credential: 'key' })
  })

  test('a hold with no list, or a method switch, keeps the saved list from an earlier sign-in', () => {
    const unlisted = lists((values) => {
      values.credentials.claude.subscription = hold(null)
    }).claude
    const switched = lists((values) => {
      values.providers.codex.authentication = 'api_key'
    }).codex

    expect(unlisted).toMatchObject({ models: CLAUDE_MODELS, state: 'stale_sign_in', warns: false })
    expect(unlisted.draft).toEqual({ kind: 'after_save', method: 'subscription' })
    expect(listRead(unlisted).offered).toBe(true)
    expect(switched.draft).toEqual({ kind: 'after_save', method: 'API key' })
    expect(catalogLine(switched, NOW)).toMatch(
      /from an earlier sign-in\. The list for the API key is read after you save\.$/,
    )
  })

  test('a hold that ran out, or a removal, changes nothing', () => {
    const ranOut = lists(
      (values) => {
        values.credentials.claude.subscription = hold(LISTED)
      },
      new Set(['c'.repeat(32)]),
    )
    const removed = lists((values) => {
      values.credentials.claude.subscription = { kind: 'remove' }
    })

    expect(ranOut).toEqual(views)
    expect(removed).toEqual(views)
  })

  test('a changed key keeps no word of which models the saved key could use', () => {
    const marked = catalogViews(
      modelCatalog({
        codex: providerCatalog(
          CODEX_MODELS.map((model, index) => ({ ...model, usable: index === 0 ? false : true })),
          { authentication: 'api_key' },
        ),
      }),
      true,
    )
    const values = pageValues(saved())
    values.providers.codex.authentication = 'api_key'
    const list = draftLists(marked, {
      values,
      saved: {
        providers: {
          ...saved().providers,
          codex: { ...saved().providers.codex, authentication: 'api_key' },
        },
      },
      expired: new Set(),
    }).codex

    expect(list.draft).toBeNull()
    values.credentials.codex.api_key = { ...hold(null), hold: { ...hold(null).hold } }
    const changed = draftLists(marked, {
      values,
      saved: {
        providers: {
          ...saved().providers,
          codex: { ...saved().providers.codex, authentication: 'api_key' },
        },
      },
      expired: new Set(),
    }).codex
    expect(changed.models.every((model) => model.usable === null)).toBe(true)
  })

  test('a saved list whose reread failed is still marked as from an earlier sign-in', () => {
    const failed = catalogViews(
      modelCatalog({ codex: providerCatalog(CODEX_MODELS, { state: 'failed' }) }),
      true,
    )
    const values = pageValues(saved())
    values.providers.codex.authentication = 'api_key'
    const list = draftLists(failed, { values, saved: saved(), expired: new Set() }).codex

    expect(list).toMatchObject({ state: 'stale_sign_in', readFailed: true, warns: false })
    expect(listRead(list)).toMatchObject({ name: 'Try again', warn: true })
  })

  test('a built-in list keeps its state, says it is read after the save and raises no warning', () => {
    const builtin = catalogViews(modelCatalog({ codex: builtinCatalog(CODEX_MODELS) }), true)
    const values = pageValues(saved())
    values.providers.codex.authentication = 'api_key'
    const list = draftLists(builtin, { values, saved: saved(), expired: new Set() }).codex

    expect(list).toMatchObject({ builtin: true, warns: false })
    expect(list.state).not.toBe('stale_sign_in')
    expect(catalogLine(list, NOW)).toBe(
      'Built-in list, may be out of date. The list for the API key is read after you save.',
    )
  })
})

describe('the picker under a draft list', () => {
  test('a list still on its first read says the switched method’s list is read after the save', () => {
    const waiting = catalogViews(
      modelCatalog({ codex: builtinCatalog(CODEX_MODELS, { state: 'reading' }) }),
      true,
    )
    const values = pageValues(saved())
    values.providers.codex.authentication = 'api_key'
    const notes = modelMenu({
      providers: ['codex'],
      selectable: { claude: true, codex: true },
      catalogs: draftLists(waiting, { values, saved: saved(), expired: new Set() }),
      value: null,
      query: '',
      olderOpen: { claude: false, codex: false },
      rows: menuRows(),
      now: NOW,
    })
      .flatMap((group) => ('options' in group ? group.options : []))
      .flatMap((option) => (option.kind === 'note' ? [option.text] : []))

    expect(notes).toContain('The list for the API key is read after you save.')
  })

  const menu = (catalogs: ReturnType<typeof lists>) =>
    modelMenu({
      providers: ['claude'],
      selectable: { claude: true, codex: true },
      catalogs,
      value: null,
      query: '',
      olderOpen: { claude: false, codex: false },
      rows: menuRows(),
      now: NOW,
    })

  test('a held list says when it was read and offers no read', () => {
    const options = menu(
      lists((values) => {
        values.credentials.claude.subscription = hold(LISTED)
      }),
    ).flatMap((group) => ('options' in group ? group.options : []))

    expect(options.find((option) => option.kind === 'note')).toMatchObject({
      tone: 'quiet',
      text: expect.stringMatching(/^Read when the token was checked, /),
    })
    expect(options.some((option) => option.kind === 'read')).toBe(false)
  })

  test('a list waiting for the save says so under its earlier sign-in note', () => {
    const notes = menu(
      lists((values) => {
        values.credentials.claude.subscription = hold(null)
      }),
    )
      .flatMap((group) => ('options' in group ? group.options : []))
      .flatMap((option) => (option.kind === 'note' ? [option.text] : []))

    expect(notes).toEqual([
      expect.stringMatching(/^From an earlier sign-in/),
      'The list for the subscription is read after you save.',
    ])
  })
})
