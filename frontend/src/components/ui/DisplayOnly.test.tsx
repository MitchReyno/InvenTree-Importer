import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { DisplayOnly } from './DisplayOnly'

test('restored content can’t be used, and says outside it that it is updating', () => {
  render(
    <DisplayOnly>
      <button>Save</button>
    </DisplayOnly>,
  )

  const content = screen.getByText('Save').parentElement!
  expect(content).toHaveAttribute('inert')
  expect(content).toHaveAttribute('aria-busy', 'true')
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent('Showing saved data while it updates')
  expect(content).not.toContainElement(status)
})
