import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { UndeterminedValue } from './UndeterminedValue'

describe('UndeterminedValue', () => {
  it('says the field could not be determined, with the reason under it and no level', () => {
    render(<UndeterminedValue field="Date code" why="The code is scratched off." />)
    const button = screen.getByRole('button', {
      name: 'Date code: could not determine. Show why.',
    })

    expect(button).toHaveTextContent(/^Could not determine$/)
    expect(screen.getByText('The code is scratched off.')).toBeInTheDocument()
    expect(screen.queryByText(/confidence/)).not.toBeInTheDocument()
  })

  it('shows a dash in the compact form, with the words in its tooltip', () => {
    render(<UndeterminedValue field="Date code" why="The code is scratched off." compact />)
    const button = screen.getByRole('button', { name: 'Date code: could not determine. Show why.' })

    expect(button).toHaveTextContent(/^—$/)
    expect(button).toHaveAttribute('title', 'Could not determine · The code is scratched off.')
    expect(screen.queryByText('The code is scratched off.')).not.toBeInTheDocument()
  })

  it('gives the reason in its details and offers to enter a value', async () => {
    const user = userEvent.setup()
    const enter = vi.fn()
    render(
      <UndeterminedValue
        field="Date code"
        why="The code is scratched off."
        compact
        onEnter={enter}
      />,
    )
    await user.click(screen.getByRole('button'))

    const details = await screen.findByRole('dialog', { name: 'Date code: could not determine' })
    expect(details).toHaveTextContent('Date code')
    expect(details).toHaveTextContent('Could not determine')
    expect(details).toHaveTextContent('The code is scratched off.')
    await user.click(screen.getByRole('button', { name: 'Enter value' }))
    expect(enter).toHaveBeenCalledOnce()
  })
})
