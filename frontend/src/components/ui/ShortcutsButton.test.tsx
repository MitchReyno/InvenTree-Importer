import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { ShortcutsButton } from './ShortcutsButton'

test('the shortcuts open from their button, with a summary on hover', async () => {
  render(
    <ShortcutsButton summary="J next, K previous">
      <li>J next</li>
      <li>K previous</li>
    </ShortcutsButton>,
  )
  const button = screen.getByRole('button', { name: 'Keyboard shortcuts' })
  expect(button).toHaveAttribute('title', 'J next, K previous')
  expect(screen.queryByRole('list')).toBeNull()

  await userEvent.click(button)
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'J next',
    'K previous',
  ])
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('list')).toBeNull()
})
