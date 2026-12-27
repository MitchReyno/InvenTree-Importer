import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { Standing } from '#/records/change-standing'
import { id } from '#/test/records-stage'
import { render } from '#/test/render'
import { ChangeHead } from './ChangeHead'

const head = (standing?: Standing) => (
  <ChangeHead batchId={id(1)} title="Tolerance" standing={standing}>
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

it('links the round its sentence names', () => {
  const round = { round_number: '2', run_id: id(502) }
  const text = 'Round 2 can still set 1%.'
  render(head({ tone: 'neutral', pill: 'Waiting in round 2', text, moved: false, round }))
  expect(screen.getByRole('link', { name: 'Round 2' })).toHaveAttribute(
    'href',
    `#${id(1)}/changes/added/${id(502)}`,
  )
})

it('has no pill for a company part nobody chose', () => {
  const { container } = render(head())
  expect(container).toHaveTextContent(/^ToleranceInvenTree has 1%\.$/)
})
