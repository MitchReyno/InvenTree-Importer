import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { render } from '#/test/render'
import { OutcomeValue } from './OutcomeValue'

describe('OutcomeValue', () => {
  it('marks an unconfirmed value without adding to its text, and names it in a full row', () => {
    const { rerender } = render(<OutcomeValue used="provisional">50</OutcomeValue>)
    expect(screen.getByText('50')).toHaveAttribute('data-used', 'provisional')
    expect(screen.queryByText('Unconfirmed')).toBeNull()
    rerender(
      <OutcomeValue used="provisional" full>
        50
      </OutcomeValue>,
    )
    expect(screen.getByText('50')).toHaveTextContent(/^50$/)
    expect(screen.getByText('Unconfirmed')).toBeVisible()
  })

  it.each(['held', 'shown'] as const)('mutes a value that is %s', (used) => {
    render(
      <OutcomeValue used={used} full>
        50
      </OutcomeValue>,
    )
    expect(screen.getByText('50')).toHaveAttribute('data-used', used)
    expect(screen.queryByText('Unconfirmed')).toBeNull()
  })

  it('leaves an accepted value as it is', () => {
    render(<OutcomeValue used="accepted">50</OutcomeValue>)
    expect(screen.getByText('50')).not.toHaveAttribute('data-used')
  })
})
