import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import { HeaderDisclosureProof } from './fixtures/HeaderDisclosureProof'

test('controlled header disclosure exposes labelled content and returns focus on Escape', async () => {
  const user = userEvent.setup()
  render(<HeaderDisclosureProof />)
  const trigger = screen.getByRole('button', { name: 'Connection status' })
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await user.click(trigger)
  expect(await screen.findByRole('dialog', { name: 'Connection details' })).toBeVisible()
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(trigger).toHaveFocus()
})

test('switching disclosures keeps one open and preserves a neighbouring draft', async () => {
  const user = userEvent.setup()
  render(<HeaderDisclosureProof />)
  const draft = screen.getByRole('textbox', { name: 'Fixture draft' })
  fireEvent.change(draft, { target: { value: 'Preserve exact input Ω' } })
  await user.click(screen.getByRole('button', { name: 'Connection status' }))
  await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  expect(await screen.findByRole('dialog', { name: 'Workflow details' })).toBeVisible()
  expect(screen.queryByRole('dialog', { name: 'Connection details' })).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(draft).toHaveValue('Preserve exact input Ω')
})

test('the panel has no Close button; a click outside shuts it', async () => {
  const user = userEvent.setup()
  render(<HeaderDisclosureProof />)
  await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  const panel = await screen.findByRole('dialog', { name: 'Workflow details' })
  expect(screen.queryByRole('button', { name: /Close/ })).toBeNull()
  expect(panel).toBeVisible()
  await user.click(document.body)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('on a phone the workflow details are a centred sheet across the window, not capped by the trigger', async () => {
  const user = userEvent.setup()
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('max-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  )
  render(<HeaderDisclosureProof />)

  await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  const panel = await screen.findByRole('dialog', { name: 'Workflow details' })

  expect(panel).toHaveAttribute('data-align', 'center')
  expect(panel.style.width).toBe('calc(100vw - var(--space-12))')
  vi.unstubAllGlobals()
})
