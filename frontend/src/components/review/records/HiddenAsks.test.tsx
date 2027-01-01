import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { RecordAsk } from '#/processing/agent-requests'
import { clearPending, holdRequest, pendingMessage } from '#/processing/pending-messages'
import { recordAsk } from '#/test/record-ask'
import { render } from '#/test/render'
import { AskControl } from './AskControl'
import { HiddenAsks } from './HiddenAsks'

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
      <HiddenAsks prefix="batch:ask:" send={send} />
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
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It was never queued'))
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
  expect(await screen.findByRole('status')).toHaveTextContent('That message was queued.')
  expect(pendingMessage(KEY).request).toBeNull()
})

test('a discarded ask goes', async () => {
  holdRequest(KEY, request, 'unconfirmed')
  show(vi.fn())
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(screen.queryByRole('alert')).toBeNull()
})
