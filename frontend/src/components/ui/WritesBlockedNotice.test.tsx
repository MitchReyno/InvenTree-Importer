import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import {
  BoundaryHandoffContext,
  WriteGateContext,
  type BoundaryHandoff,
} from '#/context/WriteGateContext'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'
import { clearPending, editPending, holdRequest } from '#/processing/pending-messages'
import { clearPendingSends, settlePendingSend, startPendingSend } from '#/processing/pending-sends'
import { render } from '#/test/render'
import { WritesBlockedNotice } from './WritesBlockedNotice'

afterEach(() =>
  act(() => {
    clearPending('')
    clearPendingSends()
  }),
)

const OLD = '70000000-0000-4000-8000-000000000007'
const RESTORED = '70000000-0000-4000-8000-000000000008'

function show(gate: WriteGate, state?: BoundaryHandoff['state']) {
  const handoff = { onRetry: vi.fn(), onLoad: vi.fn() }
  render(
    <WriteGateContext.Provider value={gate}>
      <BoundaryHandoffContext.Provider value={state ? { state, ...handoff } : null}>
        <WritesBlockedNotice />
      </BoundaryHandoffContext.Provider>
    </WriteGateContext.Provider>,
  )

  return handoff
}

function restored() {
  const gate = createWriteGate()
  gate.observeHistory(OLD)
  gate.observeHistory(RESTORED)

  return gate
}

test('nothing shows until the page can no longer save', () => {
  const gate = createWriteGate()
  show(gate)
  expect(screen.queryByRole('alert')).toBeNull()

  act(() => gate.latch('update_required'))
  expect(screen.getByRole('alert')).toHaveTextContent('This app needs an update')
})

test('a missing database keeps the page’s input, so no draft is listed', () => {
  editPending('job:1', 'Check the reel')
  const gate = createWriteGate()
  gate.latch('no_database')
  show(gate)

  expect(screen.getByRole('alert')).toHaveTextContent('running without its database')
  expect(screen.queryByRole('region', { name: 'Unsent drafts' })).toBeNull()
})

test('a restored database lists unsent drafts to copy before they are discarded', () => {
  editPending('job:1', 'Check the reel')
  show(restored())

  expect(screen.getByRole('alert')).toHaveTextContent('database was restored from a backup')
  const drafts = within(screen.getByRole('region', { name: 'Unsent drafts' }))
  expect(drafts.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Check the reel'])
  expect(screen.queryByRole('region', { name: 'Unconfirmed messages' })).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

test('a kept message that went out is listed as unconfirmed, never as unsent', () => {
  const sent = { jobId: 'job', attemptId: 'attempt', text: 'Merge the reels', key: 'k' }
  holdRequest('batch:examine-lead', sent, 'unconfirmed')
  show(restored())
  const sends = within(screen.getByRole('region', { name: 'Unconfirmed messages' }))
  expect(sends.getByText('Merge the reels')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Unsent drafts' })).toBeNull()
})

test('and it lists messages never confirmed as sent', () => {
  const session = { storeKey: 'scope|batch|attempt', batchId: 'batch', attemptId: 'attempt' }
  const send = { text: 'Use the other reel', key: 'k', jobId: 'job', after: 0 }
  startPendingSend(session, { ...send, status: 'sending' })
  settlePendingSend(session.storeKey, { ...send, status: 'unconfirmed' })
  show(restored())

  const sends = within(screen.getByRole('region', { name: 'Unconfirmed messages' }))
  expect(sends.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Use the other reel',
  ])
})

test('a refused message waiting apart from a draft is listed as unsent', () => {
  const session = { storeKey: 'scope|batch|attempt', batchId: 'batch', attemptId: 'attempt' }
  const send = { text: 'For the first session', key: 'k', jobId: 'job', after: 0 }
  startPendingSend(session, { ...send, status: 'refused', problem: 'It wasn’t sent.' })
  show(restored())
  const drafts = within(screen.getByRole('region', { name: 'Unsent drafts' }))
  expect(drafts.getByText('For the first session')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Unconfirmed messages' })).toBeNull()
})

test('the restored data loads only once it has been read', async () => {
  const name = 'Discard unsaved input and load the restored data'
  show(restored(), 'reading')
  expect(screen.getByRole('button', { name })).toBeDisabled()

  const read = show(restored(), 'read')
  await userEvent.click(screen.getAllByRole('button', { name })[1])
  expect(read.onLoad).toHaveBeenCalledTimes(1)
})

test('a restored read that failed is tried again', async () => {
  const { onLoad, onRetry } = show(restored(), 'failed')
  await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }))

  expect(onRetry).toHaveBeenCalledTimes(1)
  expect(onLoad).not.toHaveBeenCalled()
})
