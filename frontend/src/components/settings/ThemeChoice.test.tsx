import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { render } from '#/test/render'
import { themeController } from '#/theme/theme'
import { ThemeChoice } from './ThemeChoice'

afterEach(() => act(() => themeController().choose('system')))

test('choosing a theme sets the app’s own', async () => {
  render(<ThemeChoice />)
  expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()

  await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
  expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
  expect(themeController().choice()).toBe('dark')
})

test('a group named from outside shows no label of its own', () => {
  render(
    <>
      <b id="row">Colours</b>
      <ThemeChoice labelledBy="row" />
    </>,
  )
  expect(screen.getByRole('radiogroup', { name: 'Colours' })).toBeVisible()
  expect(screen.queryByText('Theme')).toBeNull()
})
