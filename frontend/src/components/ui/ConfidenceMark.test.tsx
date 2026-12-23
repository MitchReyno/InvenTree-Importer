import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ConfidenceMark } from './ConfidenceMark'

describe('ConfidenceMark', () => {
  it.each([
    ['high', 'High', 3],
    ['medium', 'Medium', 2],
    ['low', 'Low', 1],
  ] as const)('shows %s as its word and %i filled bars', (level, word, filled) => {
    const { container } = render(<ConfidenceMark level={level} />)

    expect(container).toHaveTextContent(new RegExp(`^${word}$`))
    const bars = container.querySelectorAll('[data-bar]')
    expect(bars).toHaveLength(3)
    expect(container.querySelectorAll('[data-bar="on"]')).toHaveLength(filled)
    expect(bars[0]?.parentElement).toHaveAttribute('aria-hidden', 'true')
  })

  it('can name the level as a confidence, with the words in its tooltip', () => {
    render(<ConfidenceMark level="medium" suffix=" confidence" title />)

    expect(screen.getByText('Medium confidence')).toBeInTheDocument()
    expect(screen.getByTitle('Medium confidence')).toBeInTheDocument()
  })
})
