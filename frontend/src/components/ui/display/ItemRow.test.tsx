import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { ItemRow } from './ItemRow'
import { Pill } from '#/components/ui/status/Pill'

it('opens the item from the whole row, with its state as the description', async () => {
  const onOpen = vi.fn()
  render(
    <ItemRow
      id="lot-a"
      title="Packet A"
      meta="25 pieces"
      state={<Pill status="ready">Reviewed</Pill>}
      openLabel="Show Packet A"
      current
      leading={<input type="checkbox" aria-label="Select Packet A" />}
      onOpen={onOpen}
    />,
  )
  const row = screen.getByRole('button', { name: 'Show Packet A' })
  expect(row).toHaveAccessibleDescription(/Reviewed/)
  expect(row).toHaveAttribute('aria-current', 'true')
  expect(row.querySelector('[data-thumb]')).not.toBeNull()
  expect(screen.getByRole('checkbox', { name: 'Select Packet A' })).toBeInTheDocument()
  await userEvent.click(row)
  expect(onOpen).toHaveBeenCalledTimes(1)
})

it('fills its thumbnail with a near-square crop but shows a thin region whole', () => {
  const stage = () => document.querySelector('[data-photo-stage]')

  const { rerender } = render(
    <ItemRow
      id="lot-a"
      title="Packet A"
      thumb={{ src: '/crop', width: 400, height: 360 }}
      openLabel="Show Packet A"
      onOpen={vi.fn()}
    />,
  )
  expect(stage()).toHaveAttribute('data-photo-stage', 'cover')
  rerender(
    <ItemRow
      id="lot-a"
      title="Glass tube"
      thumb={{ src: '/tube', width: 300, height: 2100 }}
      openLabel="Show Glass tube"
      onOpen={vi.fn()}
    />,
  )
  expect(stage()).toHaveAttribute('data-photo-stage', 'contain')
})
