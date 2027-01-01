import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { clearPending, hasPendingMessages } from '#/processing/pending-messages'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { SharperButton, SharperOutcome, sharperPrefix, type SharperAsk } from './SharperPhoto'

const KEY = `${sharperPrefix('batch')}v1`
const ASK = 'Ask for a sharper photo'

afterEach(() => act(() => clearPending('')))

function photo(send: SharperAsk['send'], more: Partial<SharperAsk> = {}) {
  const sharper = {
    recipient: { jobId: 'lead', attemptId: 'attempt' },
    readyNow: () => true,
    send,
    ...more,
  }
  return (
    <>
      <SharperButton storeKey={KEY} sharper={sharper} name="reel.jpg" />
      <SharperOutcome storeKey={KEY} sharper={sharper} />
    </>
  )
}

test('a request survives leaving the batch, and its retry repeats it', async () => {
  const user = userEvent.setup()
  const send = vi.fn<SharperAsk['send']>().mockRejectedValueOnce(new Error('lost'))
  const first = render(photo(send))
  await user.click(screen.getByRole('button', { name: ASK }))
  await screen.findByText(/was not confirmed/)
  first.unmount()
  expect(hasPendingMessages()).toBe(true)

  render(photo(send))
  expect(screen.queryByRole('button', { name: ASK })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Asked Examine')
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

test('a request answered while nothing showed it is told when the photo shows again', async () => {
  const reply = deferred<unknown>()

  const send = () => reply.promise

  const first = render(photo(send))
  await userEvent.click(screen.getByRole('button', { name: ASK }))
  first.unmount()
  await act(async () => reply.resolve('receipt'))
  render(photo(send))
  expect(screen.getByRole('status')).toHaveTextContent('Asked Examine')
})

test('a refused request says why, and can be asked again or dismissed', async () => {
  const user = userEvent.setup()
  const send = vi.fn<SharperAsk['send']>()
  send.mockRejectedValue(new IntakeRequestError(409, 'session_not_reading'))
  render(photo(send))
  await user.click(screen.getByRole('button', { name: ASK }))
  expect(await screen.findByRole('alert')).toHaveTextContent('It wasn’t sent')
  await user.click(screen.getByRole('button', { name: ASK }))
  expect(send.mock.calls[1][0].key).not.toBe(send.mock.calls[0][0].key)
  await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a later refusal leaves nothing of the earlier success', async () => {
  const user = userEvent.setup()
  const send = vi.fn<SharperAsk['send']>().mockResolvedValueOnce('receipt')
  send.mockRejectedValueOnce(new IntakeRequestError(409, 'session_not_reading'))
  render(photo(send))
  await user.click(screen.getByRole('button', { name: ASK }))
  await screen.findByText('Asked Examine for a sharper photo.')
  await user.click(screen.getByRole('button', { name: ASK }))
  await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('status')).toBeNull()
})

test('asking waits for the read that names the session', async () => {
  const send = vi.fn<SharperAsk['send']>()
  render(photo(send, { reason: 'Updating…' }))
  await userEvent.click(screen.getByRole('button', { name: ASK }))
  expect(send).not.toHaveBeenCalled()
})
