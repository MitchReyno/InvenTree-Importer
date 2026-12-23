import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BUILT_IN_MODEL_CATALOG, type AgentModelCatalogDto } from '@invimport/contracts'
import { catalogViews, inSentence, type CatalogReads } from '#/agents/model-catalog'
import { eventTimeText } from '#/components/ui'
import {
  builtinCatalog,
  catalogModel,
  CLAUDE_MODELS,
  CODEX_MODELS,
  modelCatalog,
  providerCatalog,
  READ_AT,
} from '#/test/model-catalog'
import { ModelPicker } from './ModelPicker'

type Props = Parameters<typeof ModelPicker>[0]

const NOW = new Date(2026, 10, 26, 10, 0)
const TODAY_0912 = new Date(2026, 10, 26, 9, 12).toISOString()
const YESTERDAY_1640 = new Date(2026, 10, 25, 16, 40).toISOString()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

function picker(
  props: Partial<Props> = {},
  catalog: AgentModelCatalogDto = modelCatalog(),
  reads?: CatalogReads,
) {
  const onChange = vi.fn()
  const onReadAgain = vi.fn()
  render(
    <StrictMode>
      <ModelPicker
        label="Research model"
        providers={['claude', 'codex']}
        selectable={{ claude: true, codex: true }}
        value={null}
        fallback="Default · Claude Opus 5.5"
        catalogs={catalogViews(catalog, true, undefined, reads)}
        onChange={onChange}
        onReadAgain={onReadAgain}
        {...props}
      />
    </StrictMode>,
  )
  return {
    onChange,
    onReadAgain,
    input: screen.getByRole('combobox', { name: props.label ?? 'Research model' }),
  }
}

const optionNames = () => screen.getAllByRole('option').map((option) => option.textContent)

/** The footer of a list read at the fixtures' `READ_AT`, as `NOW` shows it. */
// `READ_AT` has its own offset, so which day it falls on depends on the machine's time zone.
const READ_AGAIN = `Read ${inSentence(eventTimeText(READ_AT, NOW.getTime())!)} · Read again`

const claudeOnly = {
  label: 'Default model',
  providers: ['claude'] as const,
  fallback: undefined,
}

test('lists each model by name with its exact ID, Claude’s older ones folded away', async () => {
  const user = userEvent.setup()
  const { input } = picker(claudeOnly)
  await user.click(input)
  expect(optionNames()).toEqual([
    'Fable 5.2 claude-fable-5-2',
    'Opus 5.5 claude-opus-5-5',
    'Sonnet 5.5 claude-sonnet-5-5',
    'Haiku 5.5 claude-haiku-5-5',
    'Fable 5.1 claude-fable-5-1',
    'Sonnet 5 claude-sonnet-5',
    'Opus 5 claude-opus-5',
    'Fable 5 claude-fable-5',
    'Older models (5)',
    READ_AGAIN,
  ])
  // Opening the group keeps the menu open, with the older models after the current ones.
  await user.click(screen.getByRole('option', { name: 'Older models (5)' }))
  expect(optionNames().slice(-7, -1)).toEqual([
    'Hide older models',
    'Haiku 4.5 claude-haiku-4-5-20251001',
    'Opus 4.8 claude-opus-4-8',
    'Opus 4.7 claude-opus-4-7',
    'Sonnet 4.6 claude-sonnet-4-6',
    'Opus 4.1 claude-opus-4-1',
  ])
})

test('search by name or ID; the older group keeps what matches folded', async () => {
  const user = userEvent.setup()
  const { input, onChange } = picker()
  await user.type(input, 'son')
  expect(optionNames()).toEqual([
    'Sonnet 5.5 claude-sonnet-5-5',
    'Sonnet 5 claude-sonnet-5',
    'Older models (1)',
    'Use “son” with Claude',
    'Use “son” with Codex',
  ])
  await user.click(screen.getByRole('option', { name: 'Older models (1)' }))
  expect(input).toHaveValue('son')
  expect(screen.getByRole('option', { name: 'Sonnet 4.6 claude-sonnet-4-6' })).toBeVisible()
  await user.clear(input)
  await user.type(input, 'gpt-6.2-s')
  expect(optionNames()).toEqual([
    'GPT-6.2-Sol gpt-6.2-sol',
    'Use “gpt-6.2-s” with Claude',
    'Use “gpt-6.2-s” with Codex',
  ])
  await user.click(screen.getByRole('option', { name: 'GPT-6.2-Sol gpt-6.2-sol' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', model: 'gpt-6.2-sol' })
})

test('a step’s choice reads by provider and name, and Default sets the step back', async () => {
  const user = userEvent.setup()
  const { input, onChange } = picker({ value: { provider: 'codex', model: 'gpt-6.2-sol' } })
  expect(screen.getByText('Codex · GPT-6.2-Sol')).toBeVisible()
  await user.click(input)
  await user.click(screen.getByRole('option', { name: 'Default · Claude Opus 5.5' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null)
})

test('a list holding only 4.x Claude models keeps them all in the folded group', async () => {
  const user = userEvent.setup()
  const older = CLAUDE_MODELS.filter((model) => model.older)
  const { input } = picker(claudeOnly, modelCatalog({ claude: providerCatalog(older) }))
  await user.click(input)
  expect(optionNames()).toEqual(['Older models (5)', READ_AGAIN])
})

test('a saved model the current list no longer offers comes first, by its name', async () => {
  const user = userEvent.setup()
  const { input } = picker({ value: { provider: 'claude', model: 'claude-opus-4-6' } })
  expect(screen.getByText('Claude · Opus 4.6')).toBeVisible()
  await user.click(input)
  expect(screen.getAllByRole('option')[0]).toHaveTextContent('Opus 4.6 claude-opus-4-6')
  expect(screen.getByText('Saved, not offered')).toBeVisible()
})

test('a model an API key can’t use says so and can still be chosen', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    codex: providerCatalog(
      [
        catalogModel('gpt-6.2-sol', 'GPT-6.2-Sol', { usable: true }),
        catalogModel('gpt-5.5', 'GPT-5.5', { usable: false }),
      ],
      { authentication: 'api_key', read_in: 'host' },
    ),
  })
  const { input, onChange } = picker({ providers: ['codex'], fallback: undefined }, catalog)
  await user.click(input)
  const blocked = screen.getByRole('option', { name: 'GPT-5.5 gpt-5.5 Key can’t use' })
  expect(blocked).not.toHaveAttribute('aria-disabled', 'true')
  await user.click(blocked)
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', model: 'gpt-5.5' })
})

test('an off provider’s models show greyed with the reason; exact IDs stay checked and offered once', async () => {
  const user = userEvent.setup()
  const { input, onChange } = picker({ selectable: { claude: true, codex: false } })
  await user.click(input)
  expect(screen.getByText('Codex · Turn Codex on to use its models')).toBeVisible()
  const sol = screen.getByRole('option', { name: 'GPT-6.2-Sol gpt-6.2-sol' })
  expect(sol).toHaveAttribute('aria-disabled', 'true')
  await user.click(sol)
  expect(onChange).not.toHaveBeenCalled()
  await user.type(input, 'claude-next-5')
  expect(optionNames()).toEqual(['Use “claude-next-5” with Claude'])
  await user.click(screen.getByRole('option', { name: 'Use “claude-next-5” with Claude' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', model: 'claude-next-5' })
  onChange.mockClear()
  await user.type(input, 'not a model!')
  const refused = screen.getByRole('option', { name: /“not a model!” isn’t a model ID/ })
  expect(refused).toHaveAttribute('aria-disabled', 'true')
  // A listed model's exact ID isn't offered again.
  await user.clear(input)
  await user.type(input, 'claude-opus-5-5')
  expect(optionNames()).toEqual(['Opus 5.5 claude-opus-5-5'])
})

test('while the first read runs, the saved model shows by its ID and an exact ID is still taken', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex], { state: 'reading' }),
  })
  const { input, onChange } = picker(
    {
      providers: ['codex'],
      fallback: undefined,
      value: { provider: 'codex', model: 'gpt-6.2-sol' },
    },
    catalog,
  )
  expect(screen.getByText('gpt-6.2-sol')).toBeVisible()
  await user.click(input)
  expect(optionNames()).toEqual(['Reading Codex’s models…', 'gpt-6.2-sol'])
  expect(screen.getByRole('option', { name: 'Reading Codex’s models…' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await user.type(input, 'gpt-7')
  await user.click(screen.getByRole('option', { name: 'Use “gpt-7” with Codex' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', model: 'gpt-7' })
})

test('a failed read keeps the last list with its time, and Try again asks for a read', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    claude: providerCatalog(CLAUDE_MODELS, {
      state: 'failed',
      read_at: YESTERDAY_1640,
      failure: 'timeout',
    }),
  })
  const { input, onReadAgain, onChange } = picker(claudeOnly, catalog)
  await user.click(input)
  const time = eventTimeText(YESTERDAY_1640, Date.now())!.replace('Yesterday', 'yesterday')
  expect(optionNames().slice(0, 3)).toEqual([
    `Couldn’t read Claude’s models just now. Showing the list from ${time}.`,
    'Try again',
    'Fable 5.2 claude-fable-5-2',
  ])
  await user.click(screen.getByRole('option', { name: 'Try again' }))
  expect(onReadAgain).toHaveBeenCalledExactlyOnceWith('claude')
  expect(onChange).not.toHaveBeenCalled()
  expect(screen.getByRole('listbox')).toBeVisible()
})

test('a setup token’s built-in list says why and points to typing an exact ID', async () => {
  const user = userEvent.setup()
  const notListed = modelCatalog({
    claude: builtinCatalog([...BUILT_IN_MODEL_CATALOG.claude], {
      state: 'not_listed',
      failure: 'not_listed',
      attempted_at: TODAY_0912,
    }),
  })
  const { input, onChange } = picker(claudeOnly, notListed)
  await user.click(input)
  expect(optionNames()[0]).toBe(
    'Claude doesn’t list models for a setup token. Type an exact ID to use another model.',
  )
  expect(optionNames()).not.toContain('Try again')
  await user.type(input, 'claude-opus-4-1')
  await user.click(screen.getByRole('option', { name: /claude-opus-4-1/ }))
  expect(onChange).toHaveBeenCalledWith({ provider: 'claude', model: 'claude-opus-4-1' })
})

test('the built-in list is marked, and a list from an earlier sign-in says so with no warning', async () => {
  const user = userEvent.setup()
  const builtin = modelCatalog({ claude: builtinCatalog([...BUILT_IN_MODEL_CATALOG.claude]) })
  const first = picker(claudeOnly, builtin)
  await user.click(first.input)
  expect(optionNames().slice(0, 2)).toEqual(['Built-in list, may be out of date', 'Try again'])
  await user.click(screen.getByRole('option', { name: 'Try again' }))
  expect(first.onReadAgain).toHaveBeenCalledExactlyOnceWith('claude')
  expect(screen.getByRole('listbox')).toBeVisible()
  document.body.innerHTML = ''

  const stale = modelCatalog({
    claude: providerCatalog(CLAUDE_MODELS, { state: 'stale_sign_in', read_at: TODAY_0912 }),
  })
  const second = picker(
    { ...claudeOnly, value: { provider: 'claude', model: 'claude-opus-4-6' } },
    stale,
  )
  await user.click(second.input)
  const time = eventTimeText(TODAY_0912, Date.now())!.replace('Today', 'today')
  expect(optionNames()[0]).toBe(`From an earlier sign-in, read ${time}.`)
  expect(screen.queryByText('Saved, not offered')).not.toBeInTheDocument()
})

test('Codex’s listed models need no catalogue of Claude’s to be picked', async () => {
  const user = userEvent.setup()
  const { input } = picker({ providers: ['codex'], fallback: undefined })
  await user.click(input)
  expect(optionNames()).toEqual([
    ...CODEX_MODELS.map((model) => `${model.name} ${model.id}`),
    READ_AGAIN,
  ])
})

test('while the first read runs, a typed ID of the hidden built-in list is still offered', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    codex: builtinCatalog([...BUILT_IN_MODEL_CATALOG.codex], { state: 'reading' }),
  })
  const { input } = picker(
    {
      providers: ['codex'],
      fallback: undefined,
      value: { provider: 'codex', model: 'gpt-6.2-sol' },
    },
    catalog,
  )
  await user.type(input, 'gpt-6.1-sol')
  expect(screen.getByRole('option', { name: 'Use “gpt-6.1-sol” with Codex' })).toBeVisible()
})

test('a search that matches nothing keeps the failed read’s note and Try again', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    claude: providerCatalog(CLAUDE_MODELS, { state: 'failed', read_at: YESTERDAY_1640 }),
  })
  const { input } = picker(claudeOnly, catalog)
  await user.type(input, 'claude-next-9')
  expect(screen.getByRole('option', { name: 'Try again' })).toBeVisible()
  expect(
    screen.getByRole('option', { name: /^Couldn’t read Claude’s models just now/ }),
  ).toBeVisible()
})

test('a current list ends with when it was read and Read again, which keeps the choice and the list open', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({ claude: providerCatalog(CLAUDE_MODELS, { read_at: TODAY_0912 }) })
  const { input, onReadAgain, onChange } = picker(claudeOnly, catalog)
  await user.click(input)
  const time = eventTimeText(TODAY_0912, Date.now())!.replace('Today', 'today')
  expect(optionNames().at(-1)).toBe(`Read ${time} · Read again`)
  await user.click(screen.getByRole('option', { name: /Read again$/ }))
  expect(onReadAgain).toHaveBeenCalledExactlyOnceWith('claude')
  expect(onChange).not.toHaveBeenCalled()
  expect(screen.getByRole('listbox')).toBeVisible()
})

test('a step’s list offers Read again for each provider it lists', async () => {
  const user = userEvent.setup()
  const { input, onReadAgain } = picker()
  await user.click(input)
  const footers = screen.getAllByRole('option', { name: /Read again$/ })
  expect(footers).toHaveLength(2)
  await user.click(footers[1]!)
  expect(onReadAgain).toHaveBeenCalledExactlyOnceWith('codex')
})

test.each([
  ['the server says a read runs', { state: 'reading' } as const, undefined],
  [
    'this browser has just asked for one',
    {},
    {
      asked: { claude: true, codex: false },
      overdue: { claude: false, codex: false },
      refused: { claude: null, codex: null },
    },
  ],
])('while %s the list’s action says Reading… and starts no other', async (_case, fields, reads) => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    claude: providerCatalog(CLAUDE_MODELS, { read_at: TODAY_0912, ...fields }),
  })
  const { input, onReadAgain } = picker(claudeOnly, catalog, reads)
  await user.click(input)
  const reading = screen.getByRole('option', { name: /Reading…$/ })
  expect(reading).toHaveAttribute('aria-disabled', 'true')
  await user.click(reading)
  expect(onReadAgain).not.toHaveBeenCalled()
  expect(screen.queryByRole('option', { name: /Read again$/ })).not.toBeInTheDocument()
})

test('a failed read that runs again says Reading… in place of Try again', async () => {
  const user = userEvent.setup()
  const catalog = modelCatalog({
    claude: providerCatalog(CLAUDE_MODELS, { state: 'failed', read_at: YESTERDAY_1640 }),
  })
  const { input } = picker(claudeOnly, catalog, {
    asked: { claude: true, codex: false },
    overdue: { claude: false, codex: false },
    refused: { claude: null, codex: null },
  })
  await user.click(input)
  expect(optionNames()[1]).toBe('Reading…')
  expect(optionNames()).not.toContain('Try again')
})

test('a search shows only what it matches, without the footer', async () => {
  const user = userEvent.setup()
  const { input } = picker({ ...claudeOnly, selectable: { claude: false, codex: false } })
  await user.type(input, 'fable 5.2')
  expect(optionNames()).toEqual(['Fable 5.2 claude-fable-5-2'])
  await user.clear(input)
  await user.type(input, 'nothing-like-this')
  expect(screen.queryByRole('option')).not.toBeInTheDocument()
  expect(screen.getByText('No models match')).toBeVisible()
})

type Asking = {
  onChange: Props['onChange']
  onRead: () => void
  /** The catalogue before the read is asked for, and the one the server answers once it is. */
  first?: AgentModelCatalogDto
  then?: AgentModelCatalogDto
}

/** A picker whose Read again marks the read as asked for, as the page's catalogue does. */
function AskingPicker({ onChange, onRead, first = modelCatalog(), then }: Asking) {
  const [asked, setAsked] = useState(false)
  // With `then`, the server's answer has landed and this browser's own request is settled.
  const reads = {
    asked: { claude: asked && !then, codex: false },
    overdue: { claude: false, codex: false },
    refused: { claude: null, codex: null },
  }
  const catalog = asked && then ? then : first

  return (
    <ModelPicker
      label="Research model"
      providers={['claude']}
      selectable={{ claude: true, codex: true }}
      value={{ provider: 'claude', model: 'claude-opus-5-5' }}
      fallback="Default · Claude Opus 5.5"
      catalogs={catalogViews(catalog, true, undefined, reads)}
      onChange={onChange}
      onReadAgain={() => {
        onRead()
        setAsked(true)
      }}
    />
  )
}

const activeOption = (input: HTMLElement) =>
  document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent

test('Enter pressed twice on Read again reads once and changes no choice', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const onRead = vi.fn()
  render(<AskingPicker onChange={onChange} onRead={onRead} />)
  const input = screen.getByRole('combobox', { name: 'Research model' })
  await user.click(input)
  // Up from the top wraps to the list's last row, its footer.
  await user.keyboard('{ArrowUp}')
  expect(activeOption(input)).toBe(READ_AGAIN)

  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  // The menu rebuilt around the row, which now reads Reading…; the picker's place stays on it.
  expect(activeOption(input)).toMatch(/Reading…$/)
  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
  expect(screen.getByRole('listbox')).toBeVisible()
})

test('Enter pressed twice on the older models toggle opens and closes it, and changes no choice', async () => {
  const user = userEvent.setup()
  const { input, onChange } = picker({
    ...claudeOnly,
    value: { provider: 'claude', model: 'claude-opus-5-5' },
  })
  await user.click(input)
  await user.keyboard('{ArrowUp}{ArrowUp}')
  expect(activeOption(input)).toBe('Older models (5)')
  await user.keyboard('{Enter}')
  expect(activeOption(input)).toBe('Hide older models')
  await user.keyboard('{Enter}')
  expect(activeOption(input)).toBe('Older models (5)')
  expect(onChange).not.toHaveBeenCalled()
})

test('Enter pressed twice on Try again over a built-in list reads once, though the first read then shows no list', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const onRead = vi.fn()
  const builtin = builtinCatalog([...BUILT_IN_MODEL_CATALOG.claude])
  render(
    <AskingPicker
      onChange={onChange}
      onRead={onRead}
      first={modelCatalog({ claude: builtin })}
      // As the server answers once the read is asked for: `reading`, still the built-in list.
      then={modelCatalog({ claude: { ...builtin, state: 'reading', read_underway: true } })}
    />,
  )
  const input = screen.getByRole('combobox', { name: 'Research model' })
  await user.click(input)
  while (activeOption(input) !== 'Try again') {
    await user.keyboard('{ArrowDown}')
  }

  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  // The group now holds only "Reading Claude’s models…" and the saved model; the row stays.
  expect(optionNames()).toContain('Reading Claude’s models…')
  expect(activeOption(input)).toBe('Reading…')
  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

test('Enter pressed twice on Try again during a search reads once and picks no match', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const onRead = vi.fn()
  const failed = providerCatalog(CLAUDE_MODELS, { state: 'failed', failure: 'timeout' })
  render(
    <AskingPicker
      onChange={onChange}
      onRead={onRead}
      first={modelCatalog({ claude: failed })}
      then={modelCatalog({ claude: { ...failed, state: 'reading', read_underway: true } })}
    />,
  )
  const input = screen.getByRole('combobox', { name: 'Research model' })
  await user.type(input, 'fable')
  await user.keyboard('{ArrowUp}')
  // Up from the first row wraps to the last match; the action is the second row.
  while (activeOption(input) !== 'Try again') {
    await user.keyboard('{ArrowUp}')
  }
  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  expect(activeOption(input)).toMatch(/Reading…$/)
  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

test('a read row kept through a search leaves with the menu', async () => {
  const user = userEvent.setup()
  const failed = providerCatalog(CLAUDE_MODELS, { state: 'failed', failure: 'timeout' })
  render(
    <AskingPicker
      onChange={vi.fn()}
      onRead={vi.fn()}
      first={modelCatalog({ claude: failed })}
      then={modelCatalog()}
    />,
  )
  const input = screen.getByRole('combobox', { name: 'Research model' })
  await user.type(input, 'fable')

  const readRows = () => optionNames().filter((name) => /Read again$/.test(name ?? ''))

  await user.click(screen.getByRole('option', { name: 'Try again' }))
  expect(readRows()).toHaveLength(1)
  await user.keyboard('{Escape}')
  await user.clear(input)
  await user.type(input, 'fable')
  expect(screen.getAllByRole('option').length).toBeGreaterThan(0)
  expect(readRows()).toHaveLength(0)
})

test('a read row kept through a search leaves when a model is picked', async () => {
  const user = userEvent.setup()
  const failed = providerCatalog(CLAUDE_MODELS, { state: 'failed', failure: 'timeout' })
  render(
    <AskingPicker
      onChange={vi.fn()}
      onRead={vi.fn()}
      first={modelCatalog({ claude: failed })}
      then={modelCatalog()}
    />,
  )
  const input = screen.getByRole('combobox', { name: 'Research model' })
  await user.type(input, 'fable')
  await user.click(screen.getByRole('option', { name: 'Try again' }))

  const readRows = () => optionNames().filter((name) => /Read again$/.test(name ?? ''))

  expect(readRows()).toHaveLength(1)
  const model = screen.getAllByRole('option').find((row) => /Fable/.test(row.textContent))
  await user.click(model!)
  await user.type(input, 'some-exact-id')
  expect(optionNames().some((name) => /^Use “some-exact-id”/.test(name ?? ''))).toBe(true)
  expect(readRows()).toHaveLength(0)
})

test.each([
  ['fewer older models', 1],
  ['no older models', 0],
])(
  'Enter pressed twice on the older toggle keeps its place when a list with %s lands',
  async (_, left) => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const older = CLAUDE_MODELS.filter((model) => model.older)
    expect(older.length).toBeGreaterThan(1)
    const landing = CLAUDE_MODELS.filter((model) => !model.older || older.indexOf(model) < left)

    function Landing() {
      const [landed, setLanded] = useState(false)
      const catalog = modelCatalog({ claude: providerCatalog(landed ? landing : CLAUDE_MODELS) })
      return (
        <>
          <button type="button" onClick={() => setLanded(true)}>
            land
          </button>
          <ModelPicker
            label="Research model"
            providers={['claude', 'codex']}
            selectable={{ claude: true, codex: true }}
            value={{ provider: 'claude', model: CLAUDE_MODELS[0].id }}
            fallback="Default"
            catalogs={catalogViews(catalog, true)}
            onChange={onChange}
            onReadAgain={vi.fn()}
          />
        </>
      )
    }

    render(<Landing />)
    const input = screen.getByRole('combobox', { name: 'Research model' })
    await user.click(input)
    while (!/^Older models/.test(activeOption(input) ?? '')) {
      await user.keyboard('{ArrowDown}')
    }
    await user.keyboard('{Enter}')
    expect(activeOption(input)).toBe('Hide older models')
    // The list lands without the menu losing focus.
    fireEvent.click(screen.getByRole('button', { name: 'land' }))
    expect(activeOption(input)).toBe('Hide older models')
    await user.keyboard('{Enter}')
    expect(activeOption(input)).toBe(left ? `Older models (${left})` : 'No older models')
    await user.keyboard('{Enter}')
    expect(activeOption(input)).toBe(left ? 'Hide older models' : 'No older models')
    expect(onChange).not.toHaveBeenCalled()
  },
)

test('typing after opening the older models puts the place on the first match', async () => {
  const user = userEvent.setup()
  const { input, onChange } = picker()
  await user.click(input)
  while (!/^Older models/.test(activeOption(input) ?? '')) {
    await user.keyboard('{ArrowDown}')
  }
  await user.keyboard('{Enter}')
  expect(activeOption(input)).toBe('Hide older models')
  await user.type(input, 'opus')
  expect(activeOption(input)).toBe('Opus 5.5 claude-opus-5-5')
  await user.keyboard('{Enter}')
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', model: 'claude-opus-5-5' })
})

test('a click on Read again with the pointer at rest, after the arrow keys moved on, leaves Enter on it', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const onRead = vi.fn()
  render(<AskingPicker onChange={onChange} onRead={onRead} />)
  const input = screen.getByRole('combobox', { name: 'Research model' })
  await user.click(input)
  const footer = screen.getByRole('option', { name: /Read again$/ })
  await user.hover(footer)
  await user.keyboard('{ArrowUp}{ArrowUp}')
  expect(activeOption(input)).not.toMatch(/Read again$/)
  // No pointer movement: only the press and release.
  fireEvent.click(footer)
  expect(onRead).toHaveBeenCalledOnce()
  expect(activeOption(input)).toMatch(/Reading…$/)
  await user.keyboard('{Enter}')
  expect(onRead).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})
