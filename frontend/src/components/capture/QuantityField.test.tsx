import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Quantity } from '#/capture/types'
import { render } from '#/test/render'
import { QuantityField } from './QuantityField'

function show(value: Quantity) {
  const onChange = vi.fn<(value: Quantity) => void>()
  render(<QuantityField value={value} onChange={onChange} />)

  return { onChange, mode: screen.getByRole('combobox', { name: 'Quantity mode' }) }
}

test('a mode is chosen as it is, and an exact quantity starts empty', async () => {
  const { mode, onChange } = show({ mode: 'inherit' })
  expect(mode).toHaveValue('inherit')
  expect(screen.queryByRole('textbox')).toBeNull()
  await userEvent.selectOptions(mode, 'Explicitly unknown')
  await userEvent.selectOptions(mode, 'Human exact quantity')

  expect(onChange.mock.calls).toEqual([[{ mode: 'unknown' }], [{ mode: 'set', value: '' }]])
})

test('a quantity not given names no batch default, as there is none', () => {
  const { mode } = show({ mode: 'inherit' })
  expect(mode).toHaveDisplayValue('Not given')
  expect(mode).not.toHaveTextContent('batch default')
})

test.each([
  ['12', true],
  ['0.5', true],
  ['0', false],
  ['1.50', false],
  ['1e3', false],
  ['1.1234567', false],
])('an exact quantity of %s is valid: %s', (value, valid) => {
  show({ mode: 'set', value })
  const field = screen.getByRole<HTMLInputElement>('textbox', { name: /^Exact quantity/ })

  expect(field.checkValidity()).toBe(valid)
})

test('typing changes the exact quantity', async () => {
  const { onChange } = show({ mode: 'set', value: '1' })
  await userEvent.type(screen.getByRole('textbox'), '8')
  expect(onChange).toHaveBeenLastCalledWith({ mode: 'set', value: '18' })
})
