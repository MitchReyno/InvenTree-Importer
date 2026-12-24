import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { InlineEdit } from './InlineEdit'

async function open() {
  const onSave = vi.fn()
  render(
    <InlineEdit label="Quantity" value="12" onSave={onSave}>
      12 pcs
    </InlineEdit>,
  )

  const trigger = () => screen.getByRole('button', { name: 'Edit Quantity: 12' })

  expect(trigger()).toHaveTextContent('12 pcs')
  await userEvent.click(trigger())
  const field = screen.getByRole('textbox', { name: 'Quantity' })
  expect(field).toHaveFocus()
  await userEvent.type(field, '0')

  return { field, onSave, trigger }
}

test('Enter saves the text and gives focus back', async () => {
  const { onSave, trigger } = await open()
  await userEvent.keyboard('{Enter}')
  expect(onSave.mock.calls).toEqual([['120']])
  expect(trigger()).toHaveFocus()
})

test('Escape saves nothing, and the next edit starts from the value', async () => {
  const { onSave, trigger } = await open()
  await userEvent.keyboard('{Escape}')
  expect(trigger()).toHaveFocus()
  await userEvent.click(trigger())
  expect(screen.getByRole('textbox')).toHaveValue('12')
  expect(onSave).not.toHaveBeenCalled()
})

test('leaving the field cancels without taking focus back', async () => {
  const { field, onSave, trigger } = await open()
  fireEvent.blur(field)
  expect(trigger()).not.toHaveFocus()
  expect(onSave).not.toHaveBeenCalled()
})
