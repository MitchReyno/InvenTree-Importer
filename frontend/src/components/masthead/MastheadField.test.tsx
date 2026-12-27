import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { MastheadField, type FieldStyle } from './MastheadField'

test.each<FieldStyle>(['window', 'fade'])('the %s field is only decoration', (style) => {
  render(<MastheadField style={style} width="content" />)
  const field = screen.getByTestId('masthead-field')
  expect(field).toHaveAttribute('data-style', style)
  expect(field).toHaveAttribute('aria-hidden', 'true')
  expect(field).toContainElement(screen.getByTestId('electronics-current'))
})
