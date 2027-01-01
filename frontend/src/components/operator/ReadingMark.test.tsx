import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { render } from '#/test/render'
import { ReadingMark } from './ReadingMark'

const chip = <span>the chip</span>

describe('ReadingMark', () => {
  it('shows Examine’s level, with what the reading was read from in its tooltip', () => {
    render(
      <ReadingMark
        readings={{ confidence: 'medium', source_kind: 'label' }}
        operator={false}
        chip={chip}
      />,
    )

    expect(
      screen.getByTitle(
        'Medium confidence. Read from label. Examine read it, but part of it was unclear; check it against the evidence.',
      ),
    ).toHaveTextContent(/^Medium$/)
    expect(screen.queryByText('the chip')).not.toBeInTheDocument()
  })

  it('keeps the chip for the operator’s reading, and for one without a level', () => {
    const { unmount } = render(
      <ReadingMark readings={{ confidence: 'high' }} operator chip={chip} />,
    )
    expect(screen.getByText('the chip')).toBeVisible()
    expect(screen.queryByText('High')).not.toBeInTheDocument()
    unmount()

    render(<ReadingMark readings={{}} operator={false} chip={chip} />)
    expect(screen.getByText('the chip')).toBeVisible()
  })
})
