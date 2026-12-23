import { screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { PartsJoined } from './PartsJoined'

const choice = { label: 'Parts using this supplier', disabled: false }

it('names the Parts that joined, and shows nothing while none has', () => {
  const props = { ...choice, onKeep: vi.fn(), onTake: vi.fn() }
  const { rerender } = render(<PartsJoined {...props} parts={[]} />)
  expect(screen.queryByRole('group')).not.toBeInTheDocument()

  rerender(<PartsJoined {...props} parts={['Ceramic capacitor', 'Strip']} />)
  expect(
    screen.getByRole('group', {
      name: 'Parts using this supplier changed since you started editing',
    }),
  ).toHaveTextContent('now also used by Ceramic capacitor, Strip')
})
