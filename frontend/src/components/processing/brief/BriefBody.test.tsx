import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { historyBrief } from '#/test/session-history'
import { BriefBody } from './BriefBody'

type Props = Parameters<typeof BriefBody>[0]

function show(props: Partial<Props>) {
  const retry = vi.fn()
  const retryButton = createRef<HTMLButtonElement>()
  const all = { brief: undefined, failed: false, retrying: false, retry, retryButton, ...props }
  render(<BriefBody {...all} />)

  return { retry, retryButton }
}

test('a brief under way says so, and one that was read shows its entries', () => {
  show({})
  expect(screen.getByRole('status')).toHaveTextContent('Reading the brief…')
  show({ brief: historyBrief(), failed: true })
  expect(screen.getByRole('list', { name: 'Your facts' })).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a brief that could not be read offers another try', async () => {
  const { retry, retryButton } = show({ failed: true })
  const button = screen.getByRole('button', { name: 'Try again' })

  expect(retryButton.current).toBe(button)
  await userEvent.click(button)
  expect(retry).toHaveBeenCalledTimes(1)
})

test('a try under way keeps its button, which sends nothing more', async () => {
  const { retry } = show({ retrying: true })
  const button = screen.getByRole('button', { name: 'Trying again…' })

  expect(button).toHaveAttribute('aria-disabled', 'true')
  await userEvent.click(button)
  expect(retry).not.toHaveBeenCalled()
})
