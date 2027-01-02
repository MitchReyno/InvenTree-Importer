import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { SavedInput } from './SavedInput'

function show() {
  const held = { text: 'Film', type: vi.fn(), enter: vi.fn(), away: vi.fn(), leave: vi.fn() }
  const page = render(<SavedInput held={held} disabled={false} />)
  return {
    held,
    disable: () => page.rerender(<SavedInput held={held} disabled />),
    close: page.unmount,
  }
}

const box = () => screen.getByRole('textbox')

test('the edit is told when its field is used, and left', async () => {
  const { held } = show()
  await userEvent.type(box(), '!')
  expect(held.type).toHaveBeenCalledWith('Film!')
  expect(held.enter).toHaveBeenCalledOnce()
  expect(held.leave).not.toHaveBeenCalled()
  await userEvent.tab()
  expect(held.leave).toHaveBeenCalledOnce()
  expect(held.away).not.toHaveBeenCalled()
})

test('another window taking the focus is not the field being left', async () => {
  const { held } = show()
  await userEvent.click(box())
  // The field stays the active one.
  fireEvent.blur(box())
  expect(held.away).toHaveBeenCalledOnce()
  expect(held.leave).not.toHaveBeenCalled()
})

test.each(['disable', 'close'] as const)('a field is left by the page: %s', async (end) => {
  const page = show()
  await userEvent.click(box())
  page[end]()
  expect(page.held.leave).toHaveBeenCalled()
})
