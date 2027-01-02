import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { ZoomTools } from './ZoomTools'

it('steps and fits the stage, and marks the ends of its range without losing focus', async () => {
  const handle = { step: vi.fn(), fit: vi.fn() }
  const stage = { current: handle }

  const { rerender } = render(<ZoomTools stage={stage} shown={1} settled={1} max={4} />)
  const out = screen.getByRole('button', { name: 'Zoom out' })
  const into = screen.getByRole('button', { name: 'Zoom in' })
  expect(out).toHaveAttribute('aria-disabled', 'true')
  expect(out).toBeEnabled()
  await userEvent.click(into)
  await userEvent.click(out)
  await userEvent.click(screen.getByRole('button', { name: 'Fit to the window' }))
  expect(handle.step.mock.calls.flat()).toEqual([1, -1])
  expect(handle.fit).toHaveBeenCalledOnce()

  rerender(<ZoomTools stage={stage} shown={4} settled={3} max={4} />)
  expect(into).toHaveAttribute('aria-disabled', 'true')
  expect(screen.getByText('400%')).toBeVisible()
  expect(screen.getByText('Zoom 300%')).toBeInTheDocument()
})
