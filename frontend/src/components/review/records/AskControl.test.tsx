import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { RecordAsk } from '#/processing/agent-requests'
import { deferred } from '#/test/deferred'
import { recordAsk } from '#/test/record-ask'
import { AskControl } from './AskControl'

let keys = 0

function renderAsk(
  send: RecordAsk['send'] = vi.fn(async () => undefined),
  value: string | null = 'Resistor',
) {
  const report = vi.fn()
  const storeKey = `ask-test:${keys++}`
  const props = {
    step: 'Research',
    prefill: 'Please check.',
    storeKey,
    ask: recordAsk({ send }),
    report,
  }
  const view = render(<AskControl {...props} value={value} />)
  return { ...view, props, report, send }
}

test('opening the message reports unsaved work, and Cancel releases it', async () => {
  const user = userEvent.setup()
  const { report } = renderAsk()
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  expect(report).toHaveBeenLastCalledWith(true)
  expect(screen.getByLabelText('Message to Research')).toHaveValue('Please check.')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(report).toHaveBeenLastCalledWith(false)
  expect(screen.getByRole('button', { name: 'Ask Research' })).toBeVisible()
})

test('a confirmed send shows Asked and releases the guard until the value changes', async () => {
  const user = userEvent.setup()
  const { report, send, props, rerender } = renderAsk()
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  expect(send).toHaveBeenCalledWith(
    {
      jobId: 'research-job',
      attemptId: 'research-attempt',
      text: 'Please check.',
      key: expect.any(String),
      source: { recordKey: 'part:1', captureRevision: '8' },
    },
    false,
  )
  expect(await screen.findByRole('status')).toHaveTextContent('Asked Research')
  expect(screen.getByRole('status')).toHaveFocus()
  expect(report).toHaveBeenLastCalledWith(false)
  rerender(<AskControl {...props} value="Resistor" />)
  expect(screen.getByRole('status')).toHaveTextContent('Asked Research')
  rerender(<AskControl {...props} value="Capacitor" />)
  expect(screen.getByRole('button', { name: 'Ask Research' })).toBeVisible()
  rerender(<AskControl {...props} value="Resistor" />)
  expect(screen.queryByRole('status')).toBeNull()
})

test('a send that is not confirmed keeps the message, without holding the record', async () => {
  const user = userEvent.setup()
  const { report } = renderAsk(vi.fn(async () => Promise.reject(new Error('lost'))))
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('was not confirmed')
  // It may be queued as written, so it can't be edited into another message.
  expect(screen.getByLabelText('Message to Research')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Retry this message' })).toBeEnabled()
  // It is no edit to discard: the page lists it until it is resolved.
  expect(report).toHaveBeenLastCalledWith(false)
})

test('an unconfirmed ask keeps its session and record, whatever the page shows at the retry', async () => {
  const user = userEvent.setup()
  const send = vi.fn<RecordAsk['send']>().mockRejectedValueOnce(new Error('lost'))
  const { props, rerender } = renderAsk(send)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  await screen.findByText(/was not confirmed/)

  // The record moved on, and its step's session ended.
  const ask = recordAsk({
    send,
    recipient: undefined,
    source: { recordKey: 'part:2', captureRevision: '9' },
  })
  rerender(<AskControl {...props} ask={ask} value="Capacitor" />)
  send.mockRejectedValueOnce(new IntakeRequestError(409, 'message_not_committed'))
  await user.click(screen.getByRole('button', { name: 'Retry this message' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  const [first, second] = send.mock.calls
  expect(second).toEqual([first[0], true])
})

test('a retry asks only for the receipt once the record has moved to another revision', async () => {
  const user = userEvent.setup()
  const send = vi.fn<RecordAsk['send']>().mockRejectedValueOnce(new Error('lost'))
  const { props, rerender } = renderAsk(send)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  await screen.findByText(/was not confirmed/)
  const ask = recordAsk({ send, source: { recordKey: 'part:1', captureRevision: '9' } })
  rerender(<AskControl {...props} ask={ask} value="Resistor" />)
  await user.click(screen.getByRole('button', { name: 'Retry this message' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(send.mock.calls[1]).toEqual([send.mock.calls[0][0], true])
})

test('an ask that arrives after its field changed is told by its words, and Ask stays', async () => {
  const user = userEvent.setup()
  const reply = deferred<unknown>()
  const { props, rerender } = renderAsk(() => reply.promise)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  // A live update changes the field, and the step it came from, before the answer.
  rerender(<AskControl {...props} step="Examine" value="Capacitor" />)
  await act(async () => reply.resolve('receipt'))
  expect(screen.getByRole('status')).toHaveTextContent('“Please check.” was queued.')
  expect(screen.queryByText(/^Asked/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Ask Examine' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('status')).toBeNull()
})

test.each([
  ['session', { recipient: { jobId: 'research-job', attemptId: 'later' } }],
  ['record', { source: { recordKey: 'part:2', captureRevision: '9' } }],
])('a receipt found after the %s changed leaves Ask available', async (_what, changed) => {
  const user = userEvent.setup()
  const send = vi.fn<RecordAsk['send']>().mockRejectedValueOnce(new Error('lost'))
  const { props, rerender } = renderAsk(send)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  await screen.findByText(/was not confirmed/)
  rerender(<AskControl {...props} ask={recordAsk({ send, ...changed })} value="Resistor" />)
  await user.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(await screen.findByRole('status')).toHaveTextContent('“Please check.” was queued.')
  expect(screen.getByRole('button', { name: 'Ask Research' })).toBeVisible()
})

test('an unrelated edit to the batch keeps Asked', async () => {
  const user = userEvent.setup()
  const { props, rerender } = renderAsk()
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  await screen.findByText('Asked Research')
  const source = { recordKey: 'part:1', captureRevision: '9' }
  rerender(<AskControl {...props} ask={recordAsk({ source })} value="Resistor" />)
  expect(screen.getByText('Asked Research')).toBeVisible()
})

test('a refused ask says why, and sends again as a new message', async () => {
  const user = userEvent.setup()
  const send = vi
    .fn<RecordAsk['send']>()
    .mockRejectedValueOnce(new IntakeRequestError(409, 'ask_source_changed'))
    .mockResolvedValueOnce(undefined)
  renderAsk(send)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'the batch has changed since this record was read',
  )
  expect(screen.getByLabelText('Message to Research')).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  await screen.findByText('Asked Research')
  expect(send.mock.calls[1][0].key).not.toBe(send.mock.calls[0][0].key)
})

test('a message nobody would read any more is hidden without holding the page', async () => {
  const user = userEvent.setup()
  const { props, report, rerender } = renderAsk()
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.type(screen.getByLabelText('Message to Research'), ' Thanks')
  rerender(<AskControl {...props} ask={recordAsk({ recipient: undefined })} value="Resistor" />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(report).toHaveBeenLastCalledWith(false)
  rerender(<AskControl {...props} value="Resistor" />)
  expect(screen.getByLabelText('Message to Research')).toHaveValue('Please check. Thanks')
  expect(report).toHaveBeenLastCalledWith(true)
})

test('a refusal keeps the message on screen once its session has ended', async () => {
  const user = userEvent.setup()
  const send = vi
    .fn<RecordAsk['send']>()
    .mockRejectedValueOnce(new IntakeRequestError(409, 'session_not_reading'))
  const { props, rerender } = renderAsk(send)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  await screen.findByRole('alert')
  const ask = recordAsk({ send, recipient: undefined })
  rerender(<AskControl {...props} ask={ask} value="Resistor" />)
  expect(screen.getByRole('alert')).toHaveTextContent('It wasn’t sent')
  expect(screen.getByLabelText('Message to Research')).toHaveValue('Please check.')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('the box can be emptied and written again', async () => {
  const user = userEvent.setup()
  renderAsk()
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  const box = screen.getByLabelText('Message to Research')
  await user.clear(box)
  expect(box).toHaveValue('')
  await user.type(box, 'Why?')
  expect(box).toHaveValue('Why?')
})

test('offers nothing where no session of the step would read it', () => {
  const ask = recordAsk({ recipient: undefined })
  render(
    <AskControl step="Research" value={null} prefill="Please check." storeKey="none" ask={ask} />,
  )
  expect(screen.queryByRole('button')).toBeNull()
})

test('closing the record with an open message releases the guard', async () => {
  const user = userEvent.setup()
  const { report, unmount } = renderAsk()
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  unmount()
  expect(report).toHaveBeenLastCalledWith(false)
})

test('locks the message while it is sending', async () => {
  const user = userEvent.setup()
  let confirm!: () => void
  const send = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        confirm = resolve
      }),
  )
  renderAsk(send)
  await user.click(screen.getByRole('button', { name: 'Ask Research' }))
  await user.click(screen.getByRole('button', { name: 'Send to Research' }))
  expect(screen.getByLabelText('Message to Research')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Send to Research' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await act(async () => confirm())
  expect(await screen.findByRole('status')).toHaveTextContent('Asked Research')
})
