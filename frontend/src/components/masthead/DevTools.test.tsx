import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { setDebugMode } from '#/test/debug-mode'
import { render } from '#/test/render'
import { DevTools } from './DevTools'

afterEach(() => {
  setDebugMode(false)
  vi.unstubAllGlobals()
})

function show(answer: () => Response) {
  const fetched = vi.fn<typeof fetch>(async () => answer())
  vi.stubGlobal('fetch', fetched)
  const onNavigate = vi.fn()
  render(<DevTools onNavigate={onNavigate} />)

  const reads = () =>
    fetched.mock.calls.filter(([input]) => String(input).endsWith('/api/v1/readiness')).length

  return { onNavigate, reads }
}

const down = () => new Response('{}', { status: 503 })

const again = () => screen.getByRole('button', { name: 'Check setup again' })

test('local setup is read as it opens, and again on request', async () => {
  const { reads } = show(down)
  await waitFor(() => expect(again()).toBeEnabled())
  const first = reads()
  expect(first).toBeGreaterThan(0)
  await userEvent.click(again())
  await waitFor(() => expect(reads()).toBeGreaterThan(first))
})

test('debug mode is turned on and off here', async () => {
  show(down)
  const debug = screen.getByRole('switch', { name: 'Debug mode' })
  expect(debug).not.toBeChecked()
  await userEvent.click(debug)
  expect(debug).toBeChecked()
  await userEvent.click(debug)
  expect(debug).not.toBeChecked()
})

test('going to the settings closes the popover', async () => {
  const { onNavigate } = show(down)
  const link = screen.getByRole('link', { name: 'Developer settings' })
  expect(link).toHaveAttribute('href', '#settings/developer')
  await userEvent.click(link)
  expect(onNavigate).toHaveBeenCalledOnce()
})
