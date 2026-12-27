import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vitest'
import type { StockDefaultField } from '@invimport/contracts'
import { STOCK_DETAILS_UNAPPLIED } from '#/capture/stock-details-note'
import type { SettingsValues } from '#/capture/settings-model'
import type { StockConflict } from '#/records/stock-details'
import { render } from '#/test/render'
import { StockDefaults } from './StockDefaults'

type Props = Parameters<typeof StockDefaults>[0]

function show(props: Partial<Props> = {}) {
  const calls = { onText: vi.fn(), onChoice: vi.fn(), onKeep: vi.fn(), onTake: vi.fn() }

  function Defaults() {
    const { register } = useForm<SettingsValues>()
    return (
      <StockDefaults
        register={register}
        problem={null}
        conflicts={[]}
        unapplied={false}
        resolving={false}
        {...calls}
        {...props}
      />
    )
  }

  render(<Defaults />)

  return calls
}

test.each(['Stock batch', 'Stock tags', 'Packaging', 'Currency'])(
  'typing in %s waits for a pause',
  async (label) => {
    const { onText, onChoice } = show()
    await userEvent.type(screen.getByRole('textbox', { name: label }), 'A')
    expect(onText).toHaveBeenCalledOnce()
    expect(onChoice).not.toHaveBeenCalled()
  },
)

test('a seal is a choice, saved at once', async () => {
  const { onText, onChoice } = show()
  const seal = screen.getByRole('combobox', { name: 'Seal' })
  expect(seal).toHaveDisplayValue('Not stated')
  await userEvent.selectOptions(seal, within(seal).getAllByRole('option')[1])
  expect(onChoice).toHaveBeenCalledOnce()
  expect(onText).not.toHaveBeenCalled()
})

test.each([
  ['batch', 'Stock batch'],
  ['tags', 'Stock tags'],
  ['packaging', 'Packaging'],
  ['currency', 'Currency'],
] as const)('a %s changed elsewhere is kept or taken by its own field', async (field, label) => {
  const conflicts: StockConflict<StockDefaultField>[] = [{ field, now: 'NEW' }]
  const { onKeep, onTake } = show({ conflicts })
  const changed = within(screen.getByRole('group', { name: new RegExp(`^${label} changed`) }))
  expect(changed.getByText(/now NEW\./)).toBeVisible()
  await userEvent.click(changed.getByRole('button', { name: 'Keep mine' }))
  await userEvent.click(changed.getByRole('button', { name: 'Take the new value' }))
  expect([onKeep.mock.calls, onTake.mock.calls]).toEqual([[[field]], [[field]]])
})

test('a change can’t be settled while a save is unconfirmed', () => {
  show({ conflicts: [{ field: 'batch', now: 'NEW' }], resolving: true })
  expect(screen.getByRole('button', { name: 'Keep mine' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Take the new value' })).toBeDisabled()
})

test('what stops the defaults saving, or applying, is said', () => {
  show({ problem: 'Enter a three-letter currency.', unapplied: true })
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a three-letter currency.')
  expect(screen.getByText(STOCK_DETAILS_UNAPPLIED)).toBeVisible()
})

test('and neither is said without cause', () => {
  show()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(STOCK_DETAILS_UNAPPLIED)).toBeNull()
})
