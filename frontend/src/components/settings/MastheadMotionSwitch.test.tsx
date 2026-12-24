import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { render } from '#/test/render'
import { mastheadMotionController } from '#/theme/masthead-motion'
import { MastheadMotionSwitch } from './MastheadMotionSwitch'

afterEach(() => act(() => mastheadMotionController().choose('on')))

test('the switch stops the electronics on this device, and starts them again', async () => {
  render(<MastheadMotionSwitch />)
  const toggle = screen.getByRole('switch', { name: 'Animate the electronics' })
  expect(toggle).toBeChecked()

  await userEvent.click(toggle)
  expect(toggle).not.toBeChecked()
  expect(mastheadMotionController().motion()).toBe('off')
  await userEvent.click(toggle)
  expect(mastheadMotionController().motion()).toBe('on')
})
