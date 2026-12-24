import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { NotOfferedPill } from './NotOfferedPill'

test('a model no longer offered is named, linking to where another is picked', () => {
  render(<NotOfferedPill name="Opus 4.8" />)

  const link = screen.getByRole('link', { name: /Not offered: Opus 4\.8/ })
  expect(link).toHaveAttribute('href', '#settings/agents/models')
  expect(link).toHaveAttribute('title', 'Pick another model in Settings › Agents')
})
