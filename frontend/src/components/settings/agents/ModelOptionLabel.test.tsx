import { expect, test } from 'vitest'
import { catalogViews, type CatalogViews } from '#/agents/model-catalog'
import { catalogModel, modelCatalog, providerCatalog } from '#/test/model-catalog'
import { render } from '#/test/render'
import type { MenuLive, ModelOption } from './model-options'
import { ModelOptionLabel } from './ModelOptionLabel'

// These options read nothing of the menu's own state.
const live = {} as MenuLive

const opus: ModelOption = {
  kind: 'model',
  provider: 'claude',
  model: 'claude-opus-5-5',
  name: 'Opus 5.5',
  unusable: false,
}

const show = (option: ModelOption, context: 'menu' | 'value' = 'menu', single = false) =>
  render(<ModelOptionLabel option={option} context={context} single={single} live={live} />)
    .container

test('in the menu a model shows its exact ID, once, and whether the key can use it', () => {
  expect(show(opus)).toHaveTextContent(/^Opus 5\.5 claude-opus-5-5$/)
  expect(show({ ...opus, name: opus.model })).toHaveTextContent(/^claude-opus-5-5$/)
  expect(show({ ...opus, unusable: true })).toHaveTextContent(/Key can’t use$/)
})

test('chosen, it reads by name, after its provider unless only one is listed', () => {
  expect(show(opus, 'value')).toHaveTextContent(/^Claude · Opus 5\.5$/)
  expect(show(opus, 'value', true)).toHaveTextContent(/^Opus 5\.5$/)
})

test('a note being read has bars above its words; any other is only words', () => {
  const note = { kind: 'note', provider: 'claude', text: 'Reading models' } as const
  const reading = show({ ...note, tone: 'reading' })
  const quiet = show({ ...note, tone: 'quiet' })
  expect(reading).toHaveTextContent(/^Reading models$/)
  expect(reading.firstElementChild!.childElementCount).toBe(1)
  expect(quiet.firstElementChild!.childElementCount).toBe(0)
})

test('reading the list again follows when it was last read', () => {
  const now = new Date(2026, 10, 26, 10, 0).getTime()
  const claude = providerCatalog([catalogModel('claude-opus-5-5', 'Opus 5.5')], {
    read_at: new Date(2026, 10, 26, 9, 12).toISOString(),
  })

  const menu = (view: Partial<CatalogViews['claude']>): MenuLive => {
    const catalogs = catalogViews(modelCatalog({ claude }), true)

    return {
      catalogs: { ...catalogs, claude: { ...catalogs.claude, ...view } },
      query: '',
      olderOpen: { claude: false, codex: false },
      now,
    }
  }

  const read = (given: MenuLive) =>
    render(
      <ModelOptionLabel
        option={{ kind: 'read', provider: 'claude' }}
        context="menu"
        single
        live={given}
      />,
    ).container

  expect(read(menu({}))).toHaveTextContent(/^Read today .+ · Read again$/)
  expect(read(menu({ readAt: null }))).toHaveTextContent(/^Read again$/)
})

test.each<[ModelOption, string]>([
  [{ kind: 'default', label: 'Default' }, 'Default'],
  [{ kind: 'exact', provider: 'codex', model: 'gpt-x' }, 'Use “gpt-x” with Codex'],
  [{ kind: 'invalid', model: 'a b' }, '“a b” isn’t a model ID'],
])('%o reads as its own words', (option, words) => {
  expect(show(option)).toHaveTextContent(words)
})
