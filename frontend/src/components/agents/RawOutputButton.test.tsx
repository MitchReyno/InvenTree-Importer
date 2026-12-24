import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { RawOutputButton } from './RawOutputButton'
import type { RawOutputReader } from './RawOutputDialog'

test('the output stays that of the attempt opened, though the row moves on', async () => {
  const rawOutput = vi.fn<RawOutputReader['rawOutput']>().mockRejectedValue(new Error('offline'))
  const reader = { rawOutput, rawOutputTurn: vi.fn<RawOutputReader['rawOutputTurn']>() }
  const { rerender } = render(
    <RawOutputButton attemptId={H.attempt} reader={reader} subject="Research · Packet A" />,
  )
  expect(rawOutput).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Raw output: Research · Packet A' }))
  await waitFor(() => expect(rawOutput).toHaveBeenCalled())
  rerender(<RawOutputButton attemptId={H.attempt2} reader={reader} />)

  expect(screen.getByRole('dialog')).toBeVisible()
  expect(rawOutput.mock.calls.map(([attempt]) => attempt)).toEqual([H.attempt])
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await userEvent.click(screen.getByRole('button', { name: 'Raw output' }))
  await waitFor(() => expect(rawOutput.mock.lastCall?.[0]).toBe(H.attempt2))
})
