import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { FlagResolutionDto, LotFlagDto } from '@invimport/contracts'
import { liveChanged, liveReady } from '@invimport/contracts/testing'
import App from './App'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { snapshots } from './queries/snapshots'
import {
  appServer,
  batchId,
  fakeSockets,
  FakeSocket,
  lotId,
  manualWorkspace,
  warmUpBatchRoute,
} from './test/app-feature'
import { problemFlag, suggestionFlag } from './test/lot-flags'
import { render } from './test/render'

beforeAll(warmUpBatchRoute)

afterEach(() => {
  clearUnsavedDrafts()
  snapshots.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  history.replaceState(null, '', location.pathname + location.search)
})

const problem = problemFlag(lotId)

/** A server whose lot is held while a problem is open on it (`flags/session-blocks.ts`). */
function flaggedServer() {
  const server = appServer()
  const held: { flags: LotFlagDto[] } = { flags: [problem] }
  const resolved: unknown[] = []
  server.on('GET /api/v1/batches/{id}/flags', () => ({ batch_id: batchId, flags: held.flags }))
  server.on('GET /api/v1/batches/{id}/manual', () => {
    const workspace = manualWorkspace(server.batch)
    const issue = {
      code: 'agent_problem_open',
      message: 'Resolve the problem the agent flagged on this lot before approving it.',
      lot_id: lotId,
      run_id: null,
    }
    const open = held.flags.some((flag) => flag.kind === 'problem')
    return {
      ...workspace,
      lots: workspace.lots.map((lot) => ({ ...lot, issues: open ? [issue] : [] })),
    }
  })
  server.on('POST /api/v1/batches/{id}/flags/{flagId}/resolution', (request) => {
    const { flagId } = request.params
    resolved.push([flagId, request.body as FlagResolutionDto])
    held.flags = held.flags.filter((flag) => flag.id !== flagId)
    return { flag_id: flagId, state: 'resolved' }
  })
  return { server, held, resolved }
}

test('a flagged problem stops approval in Changes, and is settled on the lot it links to', async () => {
  const user = userEvent.setup()
  const { server, held, resolved } = flaggedServer()
  fakeSockets()
  location.hash = `${batchId}/changes`
  render(<App />)
  expect(await screen.findByText('1 lot can’t be approved yet')).toBeVisible()
  await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
  const socket = FakeSocket.opened.at(-1)!
  socket.open()
  socket.receive(liveReady([server.batch], { history_id: server.history }))

  await user.click(
    within(screen.getByRole('region', { name: 'Packet A' })).getByRole('link', { name: 'Resolve' }),
  )
  const flagged = await screen.findByRole('region', { name: 'Flagged by agents' })
  await waitFor(() => expect(flagged).toHaveFocus())
  await user.click(within(flagged).getByRole('button', { name: 'Resolve' }))
  await user.type(within(flagged).getByRole('textbox'), 'Measured it')

  // Another agent flags something meanwhile: it shows with no reload, and the reason stays.
  const suggestion = suggestionFlag(lotId)
  held.flags = [problem, suggestion]
  // A flag moves the batch's event head, not its revision.
  const { stream_id, sequence } = server.batch.cursor
  const cursor = { stream_id, sequence: String(BigInt(sequence) + 1n) }
  socket.receive(liveChanged({ ...server.batch, cursor }, ['processing']))
  expect(await within(flagged).findByText(suggestion.text)).toBeVisible()
  expect(within(flagged).getByRole('textbox')).toHaveValue('Measured it')

  await waitFor(() =>
    expect(within(flagged).getByRole('button', { name: 'Resolve problem' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    ),
  )
  await user.click(within(flagged).getByRole('button', { name: 'Resolve problem' }))
  await waitFor(() => expect(within(flagged).queryByText(problem.text)).toBeNull())
  expect(resolved).toEqual([[problem.id, { reason: 'Measured it' }]])

  location.hash = `${batchId}/changes`
  await waitFor(() => expect(screen.queryByText('1 lot can’t be approved yet')).toBeNull())
})
