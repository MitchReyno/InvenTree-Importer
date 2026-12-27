import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import * as icons from './icons'

test.each(Object.entries(icons))('%s is decoration in the text colour', (_name, Icon) => {
  const { container } = render(<Icon width={16} className="mark" />)
  const svg = container.querySelector('svg')!
  expect(svg).toHaveAttribute('aria-hidden', 'true')
  expect(svg).toHaveAttribute('focusable', 'false')
  expect(svg).toHaveAttribute('width', '16')
  expect(svg).toHaveClass('mark')
  expect(svg.childElementCount).toBeGreaterThan(0)
  expect(svg.outerHTML).toContain('currentColor')
})
