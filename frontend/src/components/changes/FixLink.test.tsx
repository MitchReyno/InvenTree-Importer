import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { FixLink } from './FixLink'

it('names the page with the control, and what is changed there', () => {
  render(<FixLink fix={{ place: 'Records', href: '#record', title: 'Packet A' }} />)
  const link = screen.getByRole('link', { name: 'See in Records: Packet A' })
  expect(link).toHaveAttribute('href', '#record')
})

it('is left out when no page has the control', () => {
  const { container } = render(<FixLink fix={undefined} />)
  expect(container).toBeEmptyDOMElement()
})
