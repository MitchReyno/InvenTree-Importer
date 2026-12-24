import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { AppearanceSection } from './AppearanceSection'

test('each appearance choice is named by its row', () => {
  render(<AppearanceSection />)

  // Its card has the same name.
  const [section] = screen.getAllByRole('region', { name: 'Appearance' })
  const theme = within(section).getByRole('radiogroup', { name: 'Theme' })
  expect(within(theme).getAllByRole('radio')).toHaveLength(3)
  const masthead = within(section).getByRole('radiogroup', { name: 'Masthead' })
  expect(within(masthead).getAllByRole('radio')).toHaveLength(3)
  expect(within(section).getByRole('switch', { name: 'Animate the electronics' })).toBeVisible()
})
