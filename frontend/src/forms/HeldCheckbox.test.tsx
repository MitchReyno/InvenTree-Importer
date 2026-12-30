import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { HeldCheckbox } from './HeldCheckbox'

test('held by its own change, it keeps focus and takes no other', async () => {
  const onChange = vi.fn()

  const box = (held: boolean) => (
    <HeldCheckbox aria-label="Packet A" checked={false} held={held} onChange={onChange} />
  )

  const { rerender } = render(box(false))
  const input = screen.getByRole('checkbox', { name: 'Packet A' })
  await userEvent.tab()
  await userEvent.keyboard(' ')
  expect(onChange).toHaveBeenCalledExactlyOnceWith(true)

  rerender(box(true))
  expect(input).toHaveFocus()
  expect(input).toHaveAttribute('aria-disabled', 'true')
  await userEvent.keyboard(' ')
  await userEvent.click(input)
  expect(onChange).toHaveBeenCalledOnce()
  expect(input).not.toBeChecked()

  rerender(box(false))
  expect(input).not.toHaveAttribute('aria-disabled')
})
