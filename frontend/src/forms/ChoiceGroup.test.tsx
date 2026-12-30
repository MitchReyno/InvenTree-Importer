import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ChoiceGroup } from './ChoiceGroup'

const CHOICES = [
  { id: 'receive', label: 'Receive them', help: 'Each comes in against its line.' },
  { id: 'link', label: 'Only link them', help: 'Lines stay unreceived.' },
] as const

test('each choice is named and described, and chosen by keyboard', async () => {
  const onChange = vi.fn()
  render(
    <ChoiceGroup
      legend="Receiving"
      choices={CHOICES}
      value="receive"
      disabled={false}
      onChange={onChange}
    />,
  )
  expect(screen.getByRole('group', { name: 'Receiving' })).toBeVisible()
  const first = screen.getByRole('radio', { name: 'Receive them' })
  expect(first).toBeChecked()
  expect(first).toHaveAccessibleDescription('Each comes in against its line.')
  await userEvent.tab()
  expect(first).toHaveFocus()
  await userEvent.keyboard('{ArrowDown}')
  expect(onChange).toHaveBeenCalledWith('link')
})

test('a disabled group takes no choice', () => {
  render(
    <ChoiceGroup legend="Receiving" choices={CHOICES} value="link" disabled onChange={vi.fn()} />,
  )
  for (const radio of screen.getAllByRole('radio')) {
    expect(radio).toBeDisabled()
  }
})
