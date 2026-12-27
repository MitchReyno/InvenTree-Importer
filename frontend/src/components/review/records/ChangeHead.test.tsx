import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { say, type Standing } from '#/records/change-standing'
import { id } from '#/test/records-stage'
import { render } from '#/test/render'
import { ChangeHead } from './ChangeHead'

const head = (standing?: Standing, archived = false) => (
  <ChangeHead archived={archived} batchId={id(1)} title="Tolerance" standing={standing}>
    <span>InvenTree has 1%.</span>
  </ChangeHead>
)

it('shows the pill, what InvenTree has, then the sentence that goes with the pill', () => {
  const { container, rerender } = render(
    head({
      tone: 'neutral',
      pill: 'InvenTree has this already',
      ...say('Nothing is left to do here.'),
      moved: false,
    }),
  )
  expect(container).toHaveTextContent(
    'Tolerance–InvenTree has this alreadyInvenTree has 1%.Nothing is left to do here.',
  )
  rerender(
    head({
      tone: 'warn',
      pill: 'Needs clearing',
      ...say('InvenTree has 5%.', 'Clear it.'),
      moved: true,
    }),
  )
  expect(screen.getByText('Needs clearing').closest('[data-tone]')).toHaveAttribute(
    'data-tone',
    'warn',
  )
  expect(screen.getByText('InvenTree has 5%. Clear it.')).toBeVisible()
})

it('links the round its sentence names', () => {
  const round = { round_number: '2', run_id: id(502) }
  const said = say('Round 2 can still set 1%.')
  render(head({ tone: 'neutral', pill: 'Waiting in round 2', ...said, moved: false, round }))
  expect(screen.getByRole('link', { name: 'Round 2' })).toHaveAttribute(
    'href',
    `#${id(1)}/changes/added/${id(502)}`,
  )
})

it('leaves out what to do in an archived batch, where nothing can be done', () => {
  const undone = say('Round 2 set 1%. InvenTree now has 5%.', 'Confirm 1% again, or clear it.')
  const standing = { tone: 'warn', pill: 'Undone in InvenTree', moved: true } as const
  const { rerender } = render(head({ ...standing, ...undone }, true))
  expect(screen.getByText('Round 2 set 1%. InvenTree now has 5%.')).toBeVisible()
  rerender(head({ ...standing, ...say(null, 'Clear it.') }, true))
  expect(screen.queryByText(/Clear it/)).toBeNull()
})

it('has no pill for a company part nobody chose', () => {
  const { container } = render(head())
  expect(container).toHaveTextContent(/^ToleranceInvenTree has 1%\.$/)
})
