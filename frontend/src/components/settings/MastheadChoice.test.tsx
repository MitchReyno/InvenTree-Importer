import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { render } from '#/test/render'
import { mastheadStyleController } from '#/theme/masthead-style'
import { MastheadChoice } from './MastheadChoice'

afterEach(() => act(() => mastheadStyleController().choose('bar')))

test('each place is described, and choosing one sets the app’s own', async () => {
  render(
    <>
      <b id="row">Masthead</b>
      <MastheadChoice labelledBy="row" />
    </>,
  )
  expect(screen.getByRole('radiogroup', { name: 'Masthead' })).toBeVisible()
  expect(screen.getByRole('radio', { name: 'In the bar' })).toBeChecked()
  const fade = screen.getByRole('radio', { name: 'Fading down' })
  expect(fade).toHaveAccessibleDescription('A band at the top that fades out.')

  await userEvent.click(fade)
  expect(fade).toBeChecked()
  expect(mastheadStyleController().style()).toBe('fade')
})
