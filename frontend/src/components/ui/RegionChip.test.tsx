import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { RegionChip } from './RegionChip'

const crop = { src: '/crop', width: 1500, height: 1000 }

it('sizes a region chip from the region and fits a region beyond its limits', () => {
  const chip = () => document.querySelector('[data-region-chip]')

  const stage = () => document.querySelector('[data-photo-stage]')

  const { rerender } = render(<RegionChip image={crop} alt="Label" height={64} />)
  expect(chip()).toHaveStyle({ width: '96px', height: '64px' })
  expect(stage()).toHaveAttribute('data-photo-stage', 'cover')

  rerender(<RegionChip image={{ ...crop, width: 2720, height: 300 }} alt="Slip" height={64} />)
  expect(chip()).toHaveStyle({ width: '192px', height: '64px' })
  expect(stage()).toHaveAttribute('data-photo-stage', 'contain')
})

it('asks for its own width and shows a placeholder when the region fails to load', () => {
  render(<RegionChip image={{ ...crop, sizes: '400px' }} alt="Label" height={64} />)
  const image = screen.getByRole('img', { name: 'Label' })
  expect(image).toHaveAttribute('sizes', '96px')
  fireEvent.error(image)
  expect(document.querySelector('[data-region-chip] img')).toBeNull()
  expect(screen.getByRole('img', { name: 'Label' })).toHaveTextContent('▧')
})
