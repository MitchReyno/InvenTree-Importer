import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { briefCorrection } from '#/test/brief'
import { render } from '#/test/render'
import { at } from '#/test/session-history'
import { BriefCorrection } from './BriefCorrection'

test('a correction shows the reading it replaced, its own and when it was made', () => {
  const { container } = render(<BriefCorrection correction={briefCorrection()} />)
  const row = screen.getByRole('listitem')

  expect(row).toHaveTextContent('Previous reading: 1N4001 → Corrected to: 1N4007')
  expect(row).toHaveTextContent('Your correction ·')
  expect(container.querySelector('time')).toHaveAttribute('datetime', at(3))
})

test('the agent’s own revision is never called the operator’s', () => {
  render(<BriefCorrection correction={briefCorrection({ source: 'agent' })} />)
  const row = screen.getByRole('listitem')

  expect(row).toHaveTextContent('Corrected to: 1N4007The agent’s correction ·')
  expect(row).not.toHaveTextContent(/your/i)
})

test('one made before readings were kept says so, with no time to show', () => {
  const correction = briefCorrection({
    before: null,
    earlier_known: false,
    corrected_at: null,
    actor_id: null,
    revision: null,
  })
  const { container } = render(<BriefCorrection correction={correction} />)

  expect(screen.getByRole('listitem')).toHaveTextContent(
    /^Earlier reading not kept · Corrected to: 1N4007✎ Your correction$/,
  )
  expect(container.querySelector('time')).toBeNull()
})
