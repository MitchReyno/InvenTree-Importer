import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { RecordAsk } from '#/processing/agent-requests'
import { clearPending, holdRequest, pendingMessage } from '#/processing/pending-messages'
import { deferred } from '#/test/deferred'
import { recordAsk } from '#/test/record-ask'
import { render } from '#/test/render'
import { AskControl } from '#/components/review/records/AskControl'
import { HiddenRequests } from './HiddenRequests'

const KEY = 'batch:ask:part:1:category'
const request = {
  jobId: 'job',
  attemptId: 'attempt',
  text: 'Please check.',
  key: 'key',
  source: { recordKey: 'part:1', captureRevision: '8' },
}

afterEach(() => act(() => clearPending('')))

function show(send: RecordAsk['send'], control = false) {
  const ask = recordAsk({ send })

  const page = (shown: boolean) => (
    <>
      <HiddenRequests prefix="batch:ask:" send={send} />
      {shown && <AskControl step="Research" value="x" prefill="" storeKey={KEY} ask={ask} />}
    </>
  )

  const view = render(page(control))
  return (shown: boolean) => view.rerender(page(shown))
}

test('shows an unconfirmed ask only while no control does', () => {
  holdRequest(KEY, request, 'unconfirmed')
  holdRequest('other:ask:part:1:category', request, 'unconfirmed')
  const showControl = show(vi.fn(), true)
  expect(screen.getAllByText(/was not confirmed/)).toHaveLength(1)
  expect(screen.getByLabelText('Message to Research')).toBeVisible()

  // The field stops coming from a step, so its control goes.
  showControl(false)
  expect(screen.getAllByText(/was not confirmed/)).toHaveLength(1)
  expect(screen.queryByLabelText('Message to Research')).toBeNull()
})

test('looks the message up without sending it, and keeps the answer on screen', async () => {
  const user = userEvent.setup()
  const send = vi
    .fn<RecordAsk['send']>()
    .mockRejectedValue(new IntakeRequestError(409, 'message_not_committed'))
  holdRequest(KEY, request, 'unconfirmed')
  show(send)
  await user.click(screen.getByRole('button', { name: 'Retry this message' }))
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('The server has no record of it'),
  )
  expect(screen.getByRole('alert')).toHaveTextContent('“Please check.”')
  expect(send.mock.calls).toEqual([[request, true]])
  await user.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(pendingMessage(KEY).text).toBe('')
})

test('says so when the message had arrived', async () => {
  holdRequest(KEY, request, 'unconfirmed')
  show(async () => 'receipt')
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(await screen.findByRole('status')).toHaveTextContent('“Please check.” was queued.')
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('status')).toBeNull()
})

test('a refusal that lands after its control has gone is still shown', async () => {
  const user = userEvent.setup()
  const reply = deferred<unknown>()
  const showControl = show(() => reply.promise, true)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.type(screen.getByLabelText('Message to Research'), 'Is it X7R?')
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  showControl(false)
  await act(async () => reply.reject(new IntakeRequestError(409, 'ask_source_changed')))
  expect(screen.getByRole('alert')).toHaveTextContent('“Is it X7R?”: It wasn’t sent')
})

test('a send that arrives after its control has gone says so, here or in the control', async () => {
  const user = userEvent.setup()
  const reply = deferred<unknown>()
  const showControl = show(() => reply.promise, true)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.type(screen.getByLabelText('Message to Research'), 'Is it X7R?')
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  showControl(false)
  await act(async () => reply.resolve('receipt'))
  expect(screen.getByRole('status')).toHaveTextContent('“Is it X7R?” was queued.')
  showControl(true)
  expect(screen.getAllByText(/was queued/)).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Dismiss' }))
  showControl(false)
  expect(screen.queryByRole('status')).toBeNull()
})

test('a new draft retires the old refusal', async () => {
  const user = userEvent.setup()

  const send = async () => {
    throw new IntakeRequestError(409, 'message_not_committed')
  }

  holdRequest(KEY, request, 'unconfirmed')
  const showControl = show(send)
  await user.click(screen.getByRole('button', { name: 'Retry this message' }))
  await screen.findByText(/The server has no record of it/)
  showControl(true)
  expect(screen.getAllByText(/The server has no record of it/)).toHaveLength(1)
  await user.type(screen.getByLabelText('Message to Research'), ' Thanks')
  expect(screen.queryByText(/The server has no record of it/)).toBeNull()
  showControl(false)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(pendingMessage(KEY).text).toBe('Please check. Thanks')
})

test('a discarded ask goes', async () => {
  holdRequest(KEY, request, 'unconfirmed')
  show(vi.fn())
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(screen.queryByRole('alert')).toBeNull()
})
