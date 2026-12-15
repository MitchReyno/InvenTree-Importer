import { onlineManager } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { validate, type ProcessingSnapshotDto } from '@invimport/contracts'

import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { clearPending } from '#/processing/pending-messages'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import { snapshots } from '#/queries/snapshots'
import {
  attemptId,
  batch,
  batchId,
  clientFixture,
  deferredRead,
  jobId,
  mountInventoryDrawer,
  mountView,
  questionId,
  scope,
  snapshot,
  subjectId,
  waitingHistory,
} from '#/test/processing-workspace'

import { ProcessingWorkspace } from './ProcessingWorkspace'

afterEach(() => {
  onlineManager.setOnline(true)
})

const secondQuestionId = 'e0000000-0000-4000-8000-00000000000e'

/** An Inventory session waiting on two clarifications about Packet A. */
function inventorySnapshot(captureRevision = '8', answeredIds: string[] = []) {
  const ask = (id: string, prompt: string) => ({
    ...snapshot.jobs[0].questions[0],
    id,
    state: answeredIds.includes(id) ? ('answered' as const) : ('open' as const),
    assumption: 'Treating it as new until you say.',
    subject_id: subjectId,
    spec: {
      kind: 'clarification' as const,
      prompt,
      reason: 'Stock #1712 has the same Part, date code and bin.',
    },
  })

  const value: ProcessingSnapshotDto = {
    ...snapshot,
    capture_revision: captureRevision,
    jobs: [
      {
        ...snapshot.jobs[0],
        stage: 'inventory',
        session_state: 'waiting_input',
        questions: [
          ask(questionId, 'Is Packet A already in InvenTree?'),
          ask(secondQuestionId, 'Is Packet A the reel in drawer 2?'),
        ],
      },
    ],
  }
  validate('ProcessingSnapshot', value)
  return value
}

// Stands in for leaving Processing from another tab, so the open drawer doesn't block it.
function toggleProcessing() {
  fireEvent.click(screen.getByRole('button', { name: 'Toggle Processing', hidden: true }))
}

const answerBox = (prompt: string) =>
  within(screen.getByRole('form', { name: `Session question: ${prompt}` })).getByRole('textbox', {
    name: 'Clarification',
  })

test('a drawer opened from a restored snapshot pins its session only once the fresh read lands', async () => {
  sessionStorage.clear()
  // A reload's stored Processing read: its attempt IDs are display-only stand-ins.
  snapshots.write('processing', scope, batchId, inventorySnapshot())
  const { client } = mountInventoryDrawer(inventorySnapshot())

  await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await waitFor(() =>
    expect(client.history).toHaveBeenCalledWith(batchId, jobId, undefined, attemptId),
  )
  const pins = client.history.mock.calls.flatMap((call) => (call[3] ? [call[3]] : []))
  expect(new Set(pins)).toEqual(new Set([attemptId]))
  expect(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).toBeInTheDocument()
  sessionStorage.clear()
})

test('a failed or paused read keeps a drawer answer’s draft and its guard', async () => {
  const user = userEvent.setup()
  const { client, cache, dirty, key } = mountInventoryDrawer(inventorySnapshot())
  await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await screen.findByRole('form', { name: /^Session question: Is Packet A already/ })
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)

  client.read.mockRejectedValueOnce(new Error('read_unavailable'))
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  expect(await screen.findByText(/Processing status unavailable/)).toBeInTheDocument()
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')

  const resumed = deferredRead()
  client.read.mockReturnValueOnce(resumed.promise)
  act(() => {
    onlineManager.setOnline(false)
    void cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(cache.getQueryState(key)?.fetchStatus).toBe('paused'))
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  act(() => {
    onlineManager.setOnline(true)
  })
  await act(async () => {
    resumed.resolve(inventorySnapshot())
    await resumed.promise
  })
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)
})

test('closing the drawer with an unsaved answer asks first, and discards only on request', async () => {
  const user = userEvent.setup()
  const { dirty } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')

  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(within(drawer).getByRole('alert')).toHaveTextContent(
    'Save or discard your answer before closing this session.',
  )
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)

  await user.click(within(drawer).getByRole('button', { name: 'Discard answer and close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(dirty).toHaveBeenLastCalledWith(false)
})

test('closing the drawer with an unsaved chat message asks first, and discards only on request', async () => {
  const user = userEvent.setup()
  mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  const composer = await within(drawer).findByRole('textbox', { name: 'Message Inventory' })
  await user.type(composer, 'Keep this chat draft')

  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(within(drawer).getByRole('alert')).toHaveTextContent(
    'Send or discard your unsaved message before closing this session.',
  )
  expect(composer).toHaveValue('Keep this chat draft')

  await user.click(within(drawer).getByRole('button', { name: 'Discard message and close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  clearPending('')
})

test('whitespace-only drawer draft does not hold close or reappear on reopen, and discard clears the draft', async () => {
  const user = userEvent.setup()
  mountInventoryDrawer(inventorySnapshot(), undefined, { fromRow: true })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  let drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  let composer = await within(drawer).findByRole('textbox', { name: 'Message Inventory' })
  await user.type(composer, '   ')
  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Open session: Inventory · Packet A' }))
  drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  composer = await within(drawer).findByRole('textbox', { name: 'Message Inventory' })
  expect(composer).toHaveValue('')

  await user.type(composer, 'Discard this note')
  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  await user.click(within(drawer).getByRole('button', { name: 'Discard message and close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Open session: Inventory · Packet A' }))
  drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  expect(await within(drawer).findByRole('textbox', { name: 'Message Inventory' })).toHaveValue('')
  clearPending('')
})

test('closing the drawer with both an unsaved answer and an unsaved chat message names both before discarding', async () => {
  const user = userEvent.setup()
  const { dirty } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')
  const composer = await within(drawer).findByRole('textbox', { name: 'Message Inventory' })
  await user.type(composer, 'Also keep this message')

  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(within(drawer).getByRole('alert')).toHaveTextContent(
    'Save or discard your answer and unsaved message before closing this session.',
  )
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  expect(composer).toHaveValue('Also keep this message')

  await user.click(
    within(drawer).getByRole('button', { name: 'Discard answer and message and close' }),
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(dirty).toHaveBeenLastCalledWith(false)
})

// The dimmed page beside the drawer is its backdrop, rendered just before it. Radix starts
// listening for outside presses a tick after the drawer opens.
async function clickBesideDrawer(user: ReturnType<typeof userEvent.setup>, drawer: HTMLElement) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const backdrop = drawer.previousElementSibling
  if (!(backdrop instanceof HTMLElement)) {
    throw new Error('the drawer has no backdrop')
  }
  await user.click(backdrop)
}

test('a click beside the drawer closes it and returns focus to its session row', async () => {
  const user = userEvent.setup()
  mountInventoryDrawer(inventorySnapshot(), undefined, { fromRow: true })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })

  await clickBesideDrawer(user, drawer)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Open session: Inventory · Packet A' })).toHaveFocus()
})

test('a click beside the drawer with an unsaved answer asks first, as Close does', async () => {
  const user = userEvent.setup()
  const { dirty } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')

  await clickBesideDrawer(user, drawer)
  expect(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).toBeInTheDocument()
  expect(within(drawer).getByRole('alert')).toHaveTextContent(
    'Save or discard your answer before closing this session.',
  )
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)
})

test('answering one drawer question leaves the other answerable, and focus moves to it', async () => {
  const user = userEvent.setup()
  // Opened from a session link; saving the answer remounts Processing, as Batch does.
  const { client } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })
  // A /1 question carries no options, so no placeholder cards stand in for them.
  expect(within(drawer).queryByRole('radiogroup', { name: /^Answer options/ })).toBeNull()

  const first = 'Is Packet A already in InvenTree?'
  const second = 'Is Packet A the reel in drawer 2?'
  await user.type(answerBox(first), 'Different tube')
  await user.type(answerBox(second), 'No')

  // Saving one answer reloads Processing, so neither saves while the other has a draft.
  const send = (prompt: string) =>
    within(screen.getByRole('form', { name: `Session question: ${prompt}` })).getByRole('button', {
      name: 'Send answer to the session',
    })

  expect(send(first)).toBeDisabled()
  expect(screen.getByRole('form', { name: `Session question: ${first}` })).toHaveTextContent(
    'Save or discard the other answer first',
  )
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${second}` })).getByRole('button', {
      name: 'Discard unsaved answer',
    }),
  )
  expect(send(first)).toBeEnabled()

  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(send(first))
  expect(client.answer).toHaveBeenCalledWith(
    batchId,
    questionId,
    expect.objectContaining({ expected_capture_revision: '8' }),
    expect.any(String),
  )
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: `Session question: ${first}` })).toBeNull(),
  )
  await waitFor(() => expect(answerBox(second)).toHaveFocus())

  // The other form follows the new capture revision instead of reading as superseded.
  const form = screen.getByRole('form', { name: `Session question: ${second}` })
  expect(form).not.toHaveTextContent('superseded')
  await user.type(answerBox(second), 'No, it is new')
  await user.click(send(second))
  expect(client.answer).toHaveBeenLastCalledWith(
    batchId,
    secondQuestionId,
    expect.objectContaining({ expected_capture_revision: '9' }),
    expect.any(String),
  )
})

test('a drawer draft survives its question being answered elsewhere', async () => {
  const user = userEvent.setup()
  const { client, cache, dirty, key } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')

  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  const form = screen.getByRole('form', {
    name: 'Session question: Is Packet A already in InvenTree?',
  })
  await waitFor(() =>
    expect(form).toHaveTextContent('Answered elsewhere; your unsaved answer can’t be sent.'),
  )
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)
  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(within(drawer).getByRole('alert')).toHaveTextContent('Save or discard your answer')

  // Discarding the draft lets the answered question's form go.
  await user.click(within(form).getByRole('button', { name: 'Discard unsaved answer' }))
  await waitFor(() =>
    expect(
      screen.queryByRole('form', { name: 'Session question: Is Packet A already in InvenTree?' }),
    ).toBeNull(),
  )
})

test('a drawer closes when its job moves on to another session, rather than showing that one', async () => {
  history.replaceState(null, '', `#${batchId}/processing/inventory?session=${jobId}`)
  const { client, cache, key } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })

  // The session failed and was requeued; the job's next attempt asks something else.
  const next = inventorySnapshot('9')
  next.jobs[0] = {
    ...next.jobs[0],
    attempt_id: 'f5000000-0000-4000-8000-00000000000f',
    attempt_number: '2',
    session_state: 'waiting_input',
    questions: next.jobs[0].questions.map((question) => ({
      ...question,
      id: 'f6000000-0000-4000-8000-00000000000f',
      attempt_id: 'f5000000-0000-4000-8000-00000000000f',
    })),
  }
  client.read.mockResolvedValue(next)
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('a drawer draft survives its session leaving the read', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/inventory?session=${jobId}`)
  const { client, cache, dirty, key } = mountInventoryDrawer(inventorySnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  await within(drawer).findByRole('form', { name: /^Session question: Is Packet A already/ })
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')
  // The session row is behind the open drawer, so hidden from the accessibility tree.
  expect(
    screen.getByRole('button', { name: 'Open session: Inventory · Packet A', hidden: true }),
  ).toBeInTheDocument()

  const gone = inventorySnapshot('9')
  delete gone.jobs[0].session_state
  client.read.mockResolvedValue(gone)
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  // The session row leaves the step page once the read without the session is shown.
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Open session: Inventory · Packet A', hidden: true }),
    ).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).toBeInTheDocument()
  expect(answerBox('Is Packet A already in InvenTree?')).toHaveValue('Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)

  // Discarding the last draft closes the kept drawer for good, including its session link.
  await user.click(screen.getByRole('button', { name: 'Discard unsaved answer' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(location.hash).not.toContain('session=')
  client.read.mockResolvedValue(inventorySnapshot('9'))
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('the drawer’s link to the page’s question asks first while a drawer answer is unsaved', async () => {
  const user = userEvent.setup()
  const { dirty } = mountInventoryDrawer(inventorySnapshot(), questionId)
  const drawer = await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  const second = 'Is Packet A the reel in drawer 2?'
  await within(drawer).findByRole('form', { name: `Session question: ${second}` })
  await user.type(answerBox(second), 'No')

  await user.click(within(drawer).getByRole('link', { name: 'Is Packet A already in InvenTree?' }))
  expect(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).toBeInTheDocument()
  expect(within(drawer).getByRole('alert')).toHaveTextContent('Save or discard your answer')
  expect(answerBox(second)).toHaveValue('No')
  expect(dirty).toHaveBeenLastCalledWith(true)
})

test('a drawer draft keeps its revision when another answer moves it, and says its context changed', async () => {
  const user = userEvent.setup()
  const { client, cache, dirty, key } = mountInventoryDrawer(inventorySnapshot())
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')

  client.read.mockResolvedValue(inventorySnapshot('9', [secondQuestionId]))
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  const form = screen.getByRole('form', { name: `Session question: ${first}` })
  await waitFor(() => expect(form).toHaveTextContent('Its saved context changed since you started'))
  expect(answerBox(first)).toHaveValue('Different tube')
  expect(dirty).toHaveBeenLastCalledWith(true)
})

test('other drawer forms are read-only while an answer saves', async () => {
  const user = userEvent.setup()
  const { client } = mountInventoryDrawer(inventorySnapshot())
  await screen.findByRole('form', { name: /^Session question: Is Packet A already/ })

  let finish: () => void = () => undefined

  client.answer.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () =>
        resolve({
          answer_id: 'c0000000-0000-4000-8000-000000000003',
          question_id: questionId,
          attempt_id: attemptId,
          capture_revision: '9',
          command_id: 'd0000000-0000-4000-8000-000000000004',
        })
    }),
  )
  await user.type(answerBox('Is Packet A already in InvenTree?'), 'Different tube')
  await user.click(
    within(
      screen.getByRole('form', { name: 'Session question: Is Packet A already in InvenTree?' }),
    ).getByRole('button', { name: 'Send answer to the session' }),
  )
  await waitFor(() => expect(answerBox('Is Packet A the reel in drawer 2?')).toBeDisabled())
  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await act(async () => {
    finish()
  })
  await waitFor(() => expect(answerBox('Is Packet A the reel in drawer 2?')).toBeEnabled())
})

test('the page’s clean pinned answer follows a revision a drawer answer moved', async () => {
  const user = userEvent.setup()
  const { client } = mountInventoryDrawer(inventorySnapshot(), questionId)
  await screen.findByRole('form', { name: 'Pinned application question', hidden: true })
  const second = 'Is Packet A the reel in drawer 2?'
  await screen.findByRole('form', { name: `Session question: ${second}` })
  await user.type(answerBox(second), 'No')
  client.read.mockResolvedValue(inventorySnapshot('9', [secondQuestionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${second}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: `Session question: ${second}` })).toBeNull(),
  )

  // The page behind the drawer is inert, so the drawer closes first.
  await user.click(
    within(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).getByRole('button', {
      name: 'Close',
    }),
  )
  const pinned = screen.getByRole('form', { name: 'Pinned application question' })
  expect(pinned).not.toHaveTextContent('superseded')
  await user.type(within(pinned).getByRole('textbox', { name: 'Clarification' }), 'Same tube')
  await user.click(within(pinned).getByRole('button', { name: 'Send answer to the session' }))
  expect(client.answer).toHaveBeenLastCalledWith(
    batchId,
    questionId,
    expect.objectContaining({ expected_capture_revision: '9' }),
    expect.any(String),
  )
})

test('a drawer opened from the session row stays open after an answer, focused on the next', async () => {
  const user = userEvent.setup()
  const { client } = mountInventoryDrawer(inventorySnapshot(), undefined, { fromRow: true })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const first = 'Is Packet A already in InvenTree?'
  const second = 'Is Packet A the reel in drawer 2?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )

  await waitFor(() => expect(answerBox(second)).toHaveFocus())
  expect(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).toBeInTheDocument()
  expect(screen.queryByRole('form', { name: `Session question: ${first}` })).toBeNull()
})

test('a skipped reload leaves nothing to reopen the drawer on a later visit', async () => {
  const user = userEvent.setup()
  const { client, reload } = mountInventoryDrawer(inventorySnapshot(), undefined, {
    fromRow: true,
  })
  reload.remount = false
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: `Session question: ${first}` })).toBeNull(),
  )

  // Leave Processing with the drawer open, then come back: it starts from its route alone.
  toggleProcessing()
  toggleProcessing()
  await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('an answer’s failed reload leaves nothing for another tab’s reload to carry', async () => {
  const user = userEvent.setup()
  const { client, reload, drawerRestore } = mountInventoryDrawer(inventorySnapshot(), undefined, {
    fromRow: true,
  })
  reload.remount = false
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: `Session question: ${first}` })).toBeNull(),
  )

  // Off to Records, whose save reloads the batch and re-keys every stage, then back.
  toggleProcessing()
  act(() => drawerRestore.carry())
  toggleProcessing()
  await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('focus the operator moves while the remount’s read is still pending stays where they put it', async () => {
  const user = userEvent.setup()
  const { client } = mountInventoryDrawer(inventorySnapshot(), undefined, { fromRow: true })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  // The answer's own refresh succeeds; the remounted Processing's first read is slow.
  const slow = deferredRead()
  client.read
    .mockResolvedValueOnce(inventorySnapshot('9', [questionId]))
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  const chat = await screen.findByRole('textbox', { name: 'Message Inventory' })
  chat.focus()

  await act(async () => {
    slow.resolve(inventorySnapshot('9', [questionId]))
    await slow.promise
  })
  await screen.findByRole('form', { name: 'Session question: Is Packet A the reel in drawer 2?' })
  expect(chat).toHaveFocus()
})

test('focus the operator moves while the remount’s read fails stays where they put it', async () => {
  const user = userEvent.setup()
  const { client, cache, key } = mountInventoryDrawer(inventorySnapshot(), undefined, {
    fromRow: true,
  })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  // The answer's own refresh succeeds; the remounted Processing's first read fails.
  client.read
    .mockResolvedValueOnce(inventorySnapshot('9', [questionId]))
    .mockRejectedValueOnce(new Error('read_unavailable'))
    .mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  expect(await screen.findByText(/Processing status unavailable/)).toBeInTheDocument()
  const chat = await screen.findByRole('textbox', { name: 'Message Inventory' })
  chat.focus()

  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  await screen.findByRole('form', { name: 'Session question: Is Packet A the reel in drawer 2?' })
  expect(chat).toHaveFocus()
})

/** Answers the first question from a drawer opened on the session row, remounting Processing. */
async function answerFirstFromRow(user: ReturnType<typeof userEvent.setup>) {
  const mounted = mountInventoryDrawer(inventorySnapshot(), undefined, { fromRow: true })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  mounted.client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  return mounted
}

test('closing a drawer restored after a remount returns focus to its session row', async () => {
  const user = userEvent.setup()
  await answerFirstFromRow(user)
  await waitFor(() => expect(answerBox('Is Packet A the reel in drawer 2?')).toHaveFocus())

  await user.click(
    within(screen.getByRole('dialog', { name: 'Inventory · Packet A' })).getByRole('button', {
      name: 'Close',
    }),
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Open session: Inventory · Packet A' })).toHaveFocus()
})

test('a drawer that focuses its own Close on opening still moves to the next question', async () => {
  const user = userEvent.setup()
  const { client } = mountInventoryDrawer(inventorySnapshot(), undefined, { fromRow: true })
  await user.click(
    await screen.findByRole('button', { name: 'Open session: Inventory · Packet A' }),
  )
  // Opening places focus on the drawer's first control, its Close button.
  const drawer = screen.getByRole('dialog', { name: 'Inventory · Packet A' })
  expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus()

  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  client.read.mockResolvedValue(inventorySnapshot('9', [questionId]))
  // Saving remounts Processing, and the restored drawer again focuses its Close on opening.
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  await waitFor(() => expect(answerBox('Is Packet A the reel in drawer 2?')).toHaveFocus())
})

test('saving a drawer’s last draft after its session left clears the session link', async () => {
  const user = userEvent.setup()
  const { client, cache, key } = mountInventoryDrawer(inventorySnapshot())
  const first = 'Is Packet A already in InvenTree?'
  await screen.findByRole('form', { name: `Session question: ${first}` })
  await user.type(answerBox(first), 'Different tube')
  expect(
    screen.getByRole('button', { name: 'Open session: Inventory · Packet A', hidden: true }),
  ).toBeInTheDocument()

  // The session ends; its question is still open at the same capture revision.
  const ended = inventorySnapshot('8')
  delete ended.jobs[0].session_state
  client.read.mockResolvedValue(ended)
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Open session: Inventory · Packet A', hidden: true }),
    ).not.toBeInTheDocument(),
  )
  const answered = inventorySnapshot('9', [questionId])
  delete answered.jobs[0].session_state
  client.read.mockResolvedValue(answered)
  await user.click(
    within(screen.getByRole('form', { name: `Session question: ${first}` })).getByRole('button', {
      name: 'Send answer to the session',
    }),
  )
  expect(client.answer).toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(location.hash).not.toContain('session=')
})

test('a drawer with no draft closes at once when its session leaves, clearing its link', async () => {
  const { client, cache, key } = mountInventoryDrawer(inventorySnapshot())
  await screen.findByRole('form', { name: /^Session question: Is Packet A already/ })
  const gone = inventorySnapshot('9')
  delete gone.jobs[0].session_state
  client.read.mockResolvedValue(gone)
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(location.hash).not.toContain('session=')
})

test('a session that leaves a second time has its link cleared again', async () => {
  const { client, cache, key } = mountInventoryDrawer(inventorySnapshot())
  await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  const gone = inventorySnapshot('9')
  delete gone.jobs[0].session_state

  for (let round = 1; round <= 2; round += 1) {
    client.read.mockResolvedValue(gone)
    await act(async () => {
      await cache.refetchQueries({ queryKey: key })
    })
    await waitFor(() => expect(location.hash).not.toContain('session='))
    // The session comes back and its link is followed again.
    client.read.mockResolvedValue(inventorySnapshot('9'))
    await act(async () => {
      await cache.refetchQueries({ queryKey: key })
      location.hash = `${batchId}/processing/inventory?session=${jobId}`
    })
    await screen.findByRole('dialog', { name: 'Inventory · Packet A' })
  }
})

test('a session link opens its drawer on arrival', async () => {
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue({
      ...snapshot,
      jobs: [{ ...snapshot.jobs[0], session_state: 'waiting_input' }],
    }),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } as ProcessingClient
  history.replaceState(null, '', `#${batchId}/processing/examine?session=${jobId}`)
  mountView(client, 'examine', jobId)
  const drawer = await screen.findByRole('dialog', { name: 'Examine · Packet A' })
  expect(drawer).toBeVisible()
  // Closing drops the link's query, so a later reload does not reopen the drawer.
  await userEvent.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(location.hash).toBe(`#${batchId}/processing/examine`)
})

test('a session link followed while Processing is open opens that drawer', async () => {
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue({
      ...snapshot,
      jobs: [{ ...snapshot.jobs[0], session_state: 'waiting_input' }],
    }),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } as ProcessingClient
  const view = mountView(client, 'examine')
  await screen.findByRole('button', { name: 'Open session: Examine · Packet A' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  view.rerenderWith(jobId)
  expect(await screen.findByRole('dialog', { name: 'Examine · Packet A' })).toBeVisible()
})

test('with both drafts open, neither can save until the other is saved or discarded', async () => {
  const dirty = vi.fn()
  const instruct = vi.fn().mockResolvedValue(undefined)
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ProcessingWorkspace
        batch={batch}
        client={clientFixture()}
        view="overview"
        questionId={questionId}
        navigate={vi.fn()}
        onDirtyChange={dirty}
        onSaved={vi.fn().mockResolvedValue(undefined)}
        instructions={{ text: '', instruct }}
      />
    </ServerStateProvider>,
  )
  const form = await screen.findByRole('form', { name: 'Pinned application question' })
  await userEvent.type(within(form).getByLabelText('Quantity'), '51')
  await userEvent.type(screen.getByLabelText('Instructions for the whole batch'), 'Keep apart')

  // Saving either reloads Processing, which would drop the other draft.
  expect(screen.getByRole('button', { name: 'Save instructions' })).toBeDisabled()
  expect(screen.getByText(/Save or discard the answer first/)).toBeInTheDocument()
  expect(
    within(form).getByRole('button', { name: 'Save answer and queue continuation' }),
  ).toBeDisabled()
  expect(screen.getByText(/Save or discard the batch instructions first/)).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
  expect(
    within(form).getByRole('button', { name: 'Save answer and queue continuation' }),
  ).toBeEnabled()
  expect(screen.queryByText(/Save or discard the batch instructions first/)).not.toBeInTheDocument()
  expect(dirty).toHaveBeenLastCalledWith(true)
  expect(instruct).not.toHaveBeenCalled()
})

test('a step with no retained work has no empty outputs region', async () => {
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ProcessingWorkspace
        batch={batch}
        client={clientFixture()}
        view="research"
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )

  expect(await screen.findByText('No work yet')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Outputs' })).not.toBeInTheDocument()
})

test('the drawer closes when its link points at the question already open', async () => {
  const withSession: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], session_state: 'waiting_input' }],
  }
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(withSession),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } as ProcessingClient
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ProcessingWorkspace
        batch={batch}
        client={client}
        view="examine"
        questionId={questionId}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  await userEvent.click(
    await screen.findByRole('button', { name: 'Open session: Examine · Packet A' }),
  )
  const drawer = screen.getByRole('dialog', { name: 'Examine · Packet A' })
  await userEvent.click(within(drawer).getByRole('link', { name: 'How many are in Packet A?' }))

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('while one draft saves and Processing reloads, the other cannot be edited', async () => {
  let finishInstructions: () => void = () => undefined

  let finishReload: () => void = () => undefined

  const instruct = vi.fn(
    () => new Promise<void>((resolve) => (finishInstructions = () => resolve())),
  )
  const client = clientFixture()
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ProcessingWorkspace
        batch={batch}
        client={client}
        view="overview"
        questionId={questionId}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={() => new Promise<void>((resolve) => (finishReload = () => resolve()))}
        instructions={{ text: '', instruct }}
      />
    </ServerStateProvider>,
  )
  const form = await screen.findByRole('form', { name: 'Pinned application question' })
  await userEvent.type(screen.getByLabelText('Instructions for the whole batch'), 'Keep apart')
  await userEvent.click(screen.getByRole('button', { name: 'Save instructions' }))
  expect(within(form).getByLabelText('Quantity')).toBeDisabled()
  await act(async () => finishInstructions())
  expect(within(form).getByLabelText('Quantity')).toBeEnabled()

  await userEvent.type(within(form).getByLabelText('Quantity'), '51')
  await userEvent.click(
    within(form).getByRole('button', { name: 'Save answer and queue continuation' }),
  )
  // The answer is saved and Processing is still reloading.
  await waitFor(() => expect(client.answer).toHaveBeenCalled())
  expect(screen.getByLabelText('Instructions for the whole batch')).toBeDisabled()
  await act(async () => finishReload())
  expect(screen.getByLabelText('Instructions for the whole batch')).toBeEnabled()
})

test('the drawer closes when its link moves from Overview to the step page', async () => {
  const withSession: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], session_state: 'waiting_input' }],
  }
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(withSession),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } as ProcessingClient
  const cache = createServerQueryClient()
  const props = {
    batch,
    client,
    questionId,
    navigate: vi.fn(),
    onDirtyChange: vi.fn(),
    onSaved: vi.fn().mockResolvedValue(undefined),
  }
  const view = render(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace {...props} view="overview" />
    </ServerStateProvider>,
  )
  await userEvent.click(
    await screen.findByRole('button', { name: 'Open session: Examine · Packet A' }),
  )
  expect(screen.getByRole('dialog', { name: 'Examine · Packet A' })).toBeInTheDocument()

  // The link's route is the Examine step with the same question.
  view.rerender(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace {...props} view="examine" />
    </ServerStateProvider>,
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
