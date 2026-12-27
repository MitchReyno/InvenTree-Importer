import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { Standing } from '#/records/change-standing'
import { render } from '#/test/render'
import { ChangeHead } from './ChangeHead'

const head = (standing?: Standing) => (
  <ChangeHead title="Tolerance" standing={standing}>
    <span>InvenTree has 1%.</span>
  </ChangeHead>
)

it('shows the pill, what InvenTree has, then the sentence that goes with the pill', () => {
  const { container, rerender } = render(
    head({
      tone: 'neutral',
      pill: 'InvenTree has this already',
      text: 'Nothing is left to do here.',
      moved: false,
    }),
  )
  expect(container).toHaveTextContent(
    'Tolerance–InvenTree has this alreadyInvenTree has 1%.Nothing is left to do here.',
  )
  rerender(head({ tone: 'warn', pill: 'Needs clearing', text: 'Clear it.', moved: true }))
  expect(screen.getByText('Needs clearing').closest('[data-tone]')).toHaveAttribute(
    'data-tone',
    'warn',
  )
  expect(screen.getByText('Clear it.')).toBeVisible()
})

it('has no pill for a company part nobody chose', () => {
  const { container } = render(head())
  expect(container).toHaveTextContent(/^ToleranceInvenTree has 1%\.$/)
})
