import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { catalogViews } from '#/agents/model-catalog'
import { modelCatalog } from '#/test/model-catalog'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { ModelEffortRow, type ModelEffort } from './ModelEffortRow'

const catalogs = catalogViews(modelCatalog(), true, undefined)

function show(value: ModelEffort | null) {
  const onChange = vi.fn()

  const row = (next: ModelEffort | null) => (
    <ModelEffortRow
      label="Research"
      effortLabel="Research effort"
      providers={['claude', 'codex']}
      selectable={{ claude: true, codex: true }}
      value={next}
      fallback="Default · Claude Opus 5.5"
      defaultEffort={{ value: '', label: 'High' }}
      catalogs={catalogs}
      runs="New Research sessions"
      onChange={onChange}
      onReadAgain={vi.fn()}
      note={<p>A note of its own</p>}
    />
  )

  const view = render(row(value))

  return { onChange, update: (next: ModelEffort | null) => view.rerender(row(next)) }
}

const opus = { provider: 'claude', model: 'claude-opus-5-5' } as const

const effort = () => screen.getByRole('combobox', { name: 'Research effort' })

const pick = (option: RegExp) => pickOption(userEvent.setup(), 'Research', option)

test('on Default, the effort is the default provider’s and can’t be changed', () => {
  show(null)
  expect(effort()).toBeDisabled()
  expect(effort()).toHaveDisplayValue('High')
  expect(screen.getByText('A note of its own')).toBeVisible()
})

test('a model keeps an effort it takes, across providers', async () => {
  const { onChange } = show({ ...opus, effort: 'high' })
  await pick(/^GPT-6\.2-Astra/)
  expect(onChange.mock.calls).toEqual([
    [{ provider: 'codex', model: 'gpt-6.2-astra', effort: 'high' }],
  ])
  expect(screen.queryByText(/Effort set to Default/)).toBeNull()
})

test('one that doesn’t take it goes to Default, and says so until the choice moves on', async () => {
  const { onChange, update } = show({ ...opus, effort: 'max' })
  await pick(/^Haiku 5\.5/)
  const haiku = { provider: 'claude', model: 'claude-haiku-5-5' } as const
  expect(onChange.mock.calls).toEqual([[haiku]])
  update(haiku)
  const said = screen.getByText(/^Effort set to Default: Haiku 5\.5 has no /)
  expect(said).toBeVisible()
  expect(effort()).toHaveAccessibleDescription(said.textContent!)

  update({ ...haiku, effort: 'low' })
  expect(screen.queryByText(/Effort set to Default/)).toBeNull()
})

test('picking the model already chosen changes nothing', async () => {
  const { onChange } = show({ ...opus, effort: 'high' })
  await pick(/^Opus 5\.5/)
  expect(onChange).not.toHaveBeenCalled()
})

test('an effort can be set, and set back to Default', async () => {
  const { onChange, update } = show(opus)
  expect(effort()).not.toHaveAccessibleDescription()
  await userEvent.selectOptions(effort(), 'high')
  expect(onChange).toHaveBeenLastCalledWith({ ...opus, effort: 'high' })
  update({ ...opus, effort: 'high' })
  await userEvent.selectOptions(effort(), '')
  expect(onChange).toHaveBeenLastCalledWith(opus)
})

test('Default takes the model and its effort away together', async () => {
  const { onChange } = show({ ...opus, effort: 'high' })
  await pick(/^Default · /)
  expect(onChange.mock.calls).toEqual([[null]])
})

test('a model its provider dropped is kept, with what will happen', () => {
  show({ provider: 'claude', model: 'claude-opus-3' })
  expect(
    screen.getByText(/no longer lists claude-opus-3\. New Research sessions will try it/),
  ).toBeVisible()
  expect(screen.queryByText('Not accepted')).toBeNull()
})

test('an effort its model no longer takes is kept, and named', () => {
  show({ provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' })
  expect(screen.getByText(/^Haiku 5\.5 takes no “/)).toBeVisible()
  expect(screen.queryByText('Not offered')).toBeNull()
})
