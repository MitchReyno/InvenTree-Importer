import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'
import { EnlargeButton } from './EnlargeButton'
import { SourceChip } from './SourceChip'

vi.mock('react-zoom-pan-pinch', () => import('#/test/pan-zoom-library'))

it('opens the image larger from the keyboard, and gives focus back when closed', async () => {
  render(
    <EnlargeButton image={{ src: '/a', width: 400, height: 300 }} alt="Packet front">
      <span>small</span>
    </EnlargeButton>,
  )
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.tab()
  const button = screen.getByRole('button', { name: 'Enlarge: Packet front' })
  expect(button).toHaveFocus()

  await userEvent.keyboard('{Enter}')
  expect(screen.getByRole('dialog', { name: 'Packet front' })).toBeVisible()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button).toHaveFocus()
})

const crop = (
  <EnlargeButton image={{ src: '/a', width: 400, height: 300 }} alt="Crop">
    <span>small</span>
  </EnlargeButton>
)

it('leaves a source’s details open behind it', async () => {
  render(<SourceChip source="Examine" certainty="Sure" evidence={crop} />)
  await userEvent.click(screen.getByRole('button', { name: /^Source/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Enlarge: Crop' }))
  await userEvent.click(screen.getByRole('dialog', { name: 'Crop' }))
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))

  expect(screen.queryByRole('dialog', { name: 'Crop' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Enlarge: Crop' })).toHaveFocus()
})

it('closes alone when it was opened from another dialog', async () => {
  const onClose = vi.fn()
  render(
    <Dialog title="Outer" onClose={onClose}>
      {crop}
    </Dialog>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Enlarge: Crop' }))
  await userEvent.keyboard('{Escape}')

  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Enlarge: Crop' })).toHaveFocus()
})
