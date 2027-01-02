import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { SavedElsewhere } from './SavedElsewhere'

it('says what the field holds now and offers both choices', async () => {
  const onKeep = vi.fn()
  const onTake = vi.fn()
  render(<SavedElsewhere label="Name" now="Resistor, carbon" onKeep={onKeep} onTake={onTake} />)

  expect(
    screen.getByRole('group', { name: 'Name changed since you started editing' }),
  ).toHaveTextContent('Changed since you started editing: now Resistor, carbon.')
  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
  expect(onKeep).toHaveBeenCalledOnce()
  expect(onTake).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Use the saved one' }))
  expect(onTake).toHaveBeenCalledOnce()
})
