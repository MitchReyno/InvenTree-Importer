import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { render } from '#/test/render'
import { focusAfter } from './focus-after'

const page = (
  <>
    <h3 tabIndex={-1}>Changes</h3>
    <button type="button">Clear</button>
    <input aria-label="MPN" />
  </>
)

it('moves focus on from the pressed button, or from nowhere, but not from another field', () => {
  render(page)
  const [title, clear, mpn] = [
    screen.getByRole('heading'),
    screen.getByRole('button'),
    screen.getByRole('textbox'),
  ]
  clear.focus()
  focusAfter(clear, title)
  expect(title).toHaveFocus()
  title.blur()
  focusAfter(clear, title)
  expect(title).toHaveFocus()
  mpn.focus()
  focusAfter(clear, title)
  expect(mpn).toHaveFocus()
})
