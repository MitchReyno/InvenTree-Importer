import { sessionList, sessionRow } from '#/test/agent-sessions'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { setDebugMode } from '#/test/debug-mode'
import { deferred } from '#/test/deferred'
import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { cancelVerified, freshReads } from '#/queries/fresh-reads'
import { validate, type ProcessingSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { ProcessingWorkspace } from './ProcessingWorkspace'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import type { ProcessingClient } from '#/processing/types'
import { ApiClientsProvider } from '#/context'
import { agentSettings } from '#/test/agent-settings'
import {
  attemptId,
  batch,
  batchId,
  clientFixture,
  deferredRead,
  jobId,
  mount,
  questionId,
  scope,
  snapshot,
  subjectId,
} from '#/test/processing-workspace'

/** A command that can't be used now, whether disabled or quietly waiting for a read. */
function expectUnavailable(control: HTMLElement) {
  expect(control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true').toBe(
    true,
  )
}

/** A command that can be used now. */
function expectAvailable(control: HTMLElement) {
  expect(control).toBeEnabled()
  expect(control).not.toHaveAttribute('aria-disabled')
}

afterEach(() => {
  onlineManager.setOnline(true)
})

test('shows no processing profile notice and no qualification tag on job cards', async () => {
  const client = clientFixture()
  mount(client)
  expect((await screen.findAllByText(/How many are in Packet A\?/)).length).toBeGreaterThan(0)

  expect(screen.queryByText(/Synthetic processing fixture|Native agent profile/)).toBeNull()
  expect(screen.queryByText(/synthetic fixture only|live provider not qualified/)).toBeNull()
  expect(screen.queryByText(/Closing this browser/)).toBeNull()
})

test('warm cache and cache writes cannot authorize commands; failed reads retain a pinned dirty answer', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const cache = createServerQueryClient()
  const key = serverQueryKey(scope, 'processing', batchId)
  cache.setQueryData(key, snapshot)
  const fresh = deferredRead()
  client.read.mockReturnValueOnce(fresh.promise)
  const mounted = mount(client, cache)
  expect(screen.queryByLabelText('Quantity')).not.toBeInTheDocument()
  await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  const cancel = screen.getByRole('button', { name: 'Cancel this attempt' })
  expectUnavailable(queue)
  expectUnavailable(cancel)
  expect(screen.queryByRole('button', { name: 'Send answer' })).not.toBeInTheDocument()

  act(() => {
    cache.setQueryData(key, { ...snapshot, cursor: { ...snapshot.cursor, sequence: '99' } })
  })
  expectUnavailable(queue)
  expect(screen.queryByLabelText('Quantity')).not.toBeInTheDocument()
  expect(client.start).not.toHaveBeenCalled()
  await act(async () => {
    fresh.resolve(snapshot)
    await fresh.promise
  })
  await waitFor(() => expectAvailable(queue))
  const field = await screen.findByLabelText('Quantity')
  await user.type(field, '37')
  const answer = screen.getByRole('button', { name: 'Send answer' })
  expect(answer).toBeEnabled()
  expect(field).toHaveValue('37')

  client.read.mockRejectedValueOnce(new Error('read_unavailable'))
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  expect(await screen.findByText(/Processing status unavailable/)).toBeInTheDocument()
  expectUnavailable(queue)
  expectUnavailable(cancel)
  expect(answer).toBeDisabled()
  expect(field).toHaveValue('37')
  expect(mounted.dirty).toHaveBeenLastCalledWith(true)

  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  await waitFor(() => expect(answer).toBeEnabled())
  const newer = structuredClone(snapshot)
  newer.capture_revision = '9'
  newer.jobs[0].questions[0].state = 'superseded'
  newer.jobs[0].questions.push({
    ...newer.jobs[0].questions[0],
    id: 'e0000000-0000-4000-8000-000000000005',
    state: 'open',
    steps: [{ ...newer.jobs[0].questions[0].steps[0], prompt: 'Replacement count question' }],
  })
  client.read.mockResolvedValue(newer)
  await act(async () => {
    await cache.refetchQueries({ queryKey: key })
  })
  const form = screen.getByRole('form', { name: 'Pinned application question' })
  expect(within(form).getByText('How many are in Packet A?')).toBeInTheDocument()
  expect(within(form).queryByText('Replacement count question')).not.toBeInTheDocument()
  expect(field).toHaveValue('37')
  await waitFor(() => expect(answer).toBeDisabled())
  expect(mounted.navigate).not.toHaveBeenCalled()
})

test('cold mount reads only the fresh question state, never the stale warm-cache context', async () => {
  const client = clientFixture()
  const cache = createServerQueryClient()
  const key = serverQueryKey(scope, 'processing', batchId)
  cache.setQueryData(key, snapshot)
  const fresh = deferredRead()
  client.read.mockReturnValueOnce(fresh.promise)
  mount(client, cache)
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(1))
  expect(
    screen.queryByRole('form', { name: 'Pinned application question' }),
  ).not.toBeInTheDocument()

  const current = structuredClone(snapshot)
  const currentAttempt = 'f0000000-0000-4000-8000-000000000006'
  current.capture_revision = '9'
  current.cursor.sequence = '9'
  current.jobs[0].attempt_id = currentAttempt
  current.jobs[0].attempt_number = '2'
  current.jobs[0].input_sha256 = 'b'.repeat(64)
  current.jobs[0].questions[0].state = 'answered'
  current.jobs[0].questions[0].revision = '2'
  current.jobs[0].questions.push({
    ...current.jobs[0].questions[0],
    id: 'e0000000-0000-4000-8000-000000000005',
    attempt_id: currentAttempt,
    input_sha256: 'b'.repeat(64),
    revision: '1',
    state: 'open',
    steps: [{ ...current.jobs[0].questions[0].steps[0], prompt: 'The new current question' }],
  })
  validate('ProcessingSnapshot', current)
  await act(async () => {
    fresh.resolve(current)
    await fresh.promise
  })
  // The question it names is answered now, so it shows answered rather than as a form, and
  // the newer open question is never substituted for it.
  const group = await screen.findByRole('region', { name: 'Answered' })
  expect(group).toHaveTextContent('How many are in Packet A?')
  expect(group).toHaveTextContent('Answered · details not shown')
  expect(screen.queryByRole('form', { name: 'Pinned application question' })).toBeNull()
  expect(group).not.toHaveTextContent('The new current question')
  expect(client.answer).not.toHaveBeenCalled()
})

test('uncertain start keeps the original payload and key across query refreshes', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  client.start.mockRejectedValue(new Error('acknowledgement_lost'))
  mount(client)
  await screen.findByLabelText('Quantity')
  await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  await waitFor(() => expect(queue).toBeEnabled())
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(queue).toBeEnabled())
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(2))
  expect(client.start.mock.calls[1]).toEqual(client.start.mock.calls[0])
  expect(client.start.mock.calls[0][1]).toMatchObject({
    expected_capture_revision: '8',
    subject_ids: [subjectId],
    stages: ['research', 'images'],
  })
})

test('a start with no answer is repeated as it was sent once the batch has moved on', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const first = deferred<void>()
  client.start.mockReturnValueOnce(first.promise)
  client.start.mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
  const { cache, rerender } = mount(client)
  await screen.findByLabelText('Quantity')
  await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  await waitFor(() => expectAvailable(queue))
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(1))
  // What it sent stays chosen from then until it is answered.
  const box = screen.getByRole('checkbox', { name: 'Packet A' })
  expect(box).toBeDisabled()
  await act(async () => first.reject(new Error('acknowledgement_lost')))
  expect(box).toBeDisabled()
  expect(screen.getByText(/^These lots may already be queued/)).toBeInTheDocument()

  client.read.mockResolvedValue({ ...snapshot, capture_revision: '9' })
  rerender(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace
        batch={{ ...batch, revision: '9' }}
        client={client}
        view="examine"
        questionId={questionId}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  await act(() => cache.invalidateQueries())
  await waitFor(() => expectAvailable(queue))
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(2))
  expect(client.start.mock.calls[1]).toEqual(client.start.mock.calls[0])

  // Refused, so it was never taken: the next press is a new start on the batch as it is.
  await waitFor(() => expectAvailable(queue))
  expect(box).toBeEnabled()
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(3))
  expect(client.start.mock.calls[2][1]).toMatchObject({ expected_capture_revision: '9' })
  expect(client.start.mock.calls[2][2]).not.toBe(client.start.mock.calls[0][2])
})

test('a start that never gets an answer leaves the lots free to choose after a reload', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  client.start.mockReturnValueOnce(new Promise(() => {}))
  mount(client)
  await user.click(await screen.findByRole('checkbox', { name: 'Packet A' }))

  const queue = () => screen.getByRole('button', { name: 'Queue new processing attempts' })

  await waitFor(() => expectAvailable(queue()))
  await user.click(queue())
  expect(screen.getByRole('checkbox', { name: 'Packet A' })).toBeDisabled()

  cleanup()
  mount(client)
  const box = await screen.findByRole('checkbox', { name: 'Packet A' })
  expect(box).toBeEnabled()
  expect(box).not.toBeChecked()
  await user.click(box)
  await waitFor(() => expectAvailable(queue()))
})

test('a start with no answer can be repeated after its only lot is retired', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  client.start.mockRejectedValueOnce(new Error('acknowledgement_lost'))
  const { cache, rerender } = mount(client)
  await screen.findByLabelText('Quantity')
  await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  await waitFor(() => expectAvailable(queue))
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(1))

  rerender(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace
        batch={batch}
        retiredLotIds={new Set([subjectId])}
        client={client}
        view="examine"
        questionId={questionId}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  await waitFor(() => expectAvailable(queue))
  await user.click(queue)
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(2))
  expect(client.start.mock.calls[1]).toEqual(client.start.mock.calls[0])
  await waitFor(() => expectUnavailable(queue))
})

test('a paused read blocks cached commands and stays blocked until the resumed read succeeds', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const cache = createServerQueryClient()
  cache.setDefaultOptions({
    queries: { ...cache.getDefaultOptions().queries, networkMode: 'online' },
  })
  mount(client, cache)
  await screen.findByLabelText('Quantity')
  await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  await waitFor(() => expectAvailable(queue))
  const resumed = deferredRead()
  client.read.mockReturnValueOnce(resumed.promise)
  const key = serverQueryKey(scope, 'processing', batchId)
  act(() => {
    onlineManager.setOnline(false)
    void cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(cache.getQueryState(key)?.fetchStatus).toBe('paused'))
  expectUnavailable(queue)
  expectUnavailable(screen.getByRole('button', { name: 'Cancel this attempt' }))
  act(() => {
    onlineManager.setOnline(true)
  })
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))
  expectUnavailable(queue)
  await act(async () => {
    resumed.resolve(snapshot)
    await resumed.promise
  })
  await waitFor(() => expectAvailable(queue))
})

test('archiving a verified workspace preserves the draft but refuses every mutation', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const mounted = mount(client)
  const quantity = await screen.findByLabelText('Quantity')
  const selected = screen.getByRole('checkbox', { name: 'Packet A' })
  await user.click(selected)
  await user.type(quantity, '51')
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  const cancel = screen.getByRole('button', { name: 'Cancel this attempt' })
  const answer = screen.getByRole('button', { name: 'Send answer' })
  await waitFor(() => expect(queue).toBeEnabled())
  expect(answer).toBeEnabled()
  expect(cancel).toBeEnabled()

  mounted.rerender(
    <ServerStateProvider scope={scope} client={mounted.cache}>
      <ProcessingWorkspace
        batch={{ ...batch, archived: true }}
        client={client}
        view="examine"
        questionId={questionId}
        navigate={mounted.navigate}
        onDirtyChange={mounted.dirty}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  expect(queue).toBeDisabled()
  expect(cancel).toBeDisabled()
  expect(answer).toBeDisabled()
  expect(selected).toBeDisabled()
  expect(quantity).toBeDisabled()
  expect(quantity).toHaveValue('51')
  expect(screen.getByText(/Resume it in the batch header/)).toBeInTheDocument()
  await user.click(queue)
  await user.click(cancel)
  await user.click(answer)
  await act(async () => {
    fireEvent.submit(screen.getByRole('form', { name: 'Pinned application question' }))
  })
  expect(client.start).not.toHaveBeenCalled()
  expect(client.cancel).not.toHaveBeenCalled()
  expect(client.answer).not.toHaveBeenCalled()
  const discard = screen.getByRole('button', { name: 'Discard unsaved answer' })
  expect(discard).toBeEnabled()
  await user.click(discard)
  expect(quantity).toHaveValue('')
  expect(mounted.dirty).toHaveBeenLastCalledWith(false)
})

test('retained provenance and media blockers stay visible without replacing a pinned draft', async () => {
  const client = clientFixture()
  const mediaSource = {
    kind: 'media_version' as const,
    evidence_id: 'a0000000-0000-4000-8000-000000000007',
    version_id: 'a0000000-0000-4000-8000-000000000008',
    sha256: 'b'.repeat(64),
  }
  const withMedia: ProcessingSnapshotDto = structuredClone(snapshot)
  withMedia.jobs[0].blocked_code = 'media_not_ready'
  withMedia.jobs[0].proposals = [
    {
      id: 'e0000000-0000-4000-8000-000000000005',
      message_id: 'f0000000-0000-4000-8000-000000000006',
      value: {
        schema_version: 'research/1',
        subject_id: subjectId,
        summary: 'Synthetic descriptor receipt; no media content inspection.',
        sources: [mediaSource],
        relies_on: { fields: ['research'], sources: [mediaSource] },
      },
    },
  ]
  validate('ProcessingSnapshot', withMedia)
  client.read.mockResolvedValue(withMedia)
  mount(client)
  expect(
    await screen.findByText(/A photo or document this work uses isn’t ready/),
  ).toBeInTheDocument()
  // Source identities are internal and show only in debug mode.
  expect(screen.queryByRole('list', { name: 'Retained candidate sources' })).toBeNull()
  setDebugMode(true)
  const sources = screen.getByRole('list', { name: 'Retained candidate sources' })
  expect(within(sources).getByText('a0000000-0000-4000-8000-000000000008')).toBeInTheDocument()
  expect(within(sources).getByText('a0000000-0000-4000-8000-000000000007')).toBeInTheDocument()
  setDebugMode(false)
  expect(client.start).not.toHaveBeenCalled()
  expect(client.answer).not.toHaveBeenCalled()
})

test('stale running input exposes its exact cancel action, while explicit false suppresses legacy fallback', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const stale: ProcessingSnapshotDto = structuredClone(snapshot)
  stale.jobs[0].state = 'superseded'
  stale.jobs[0].can_cancel = true
  stale.jobs[0].questions = []
  client.read.mockResolvedValue(stale)
  const mounted = mount(client)
  const cancel = await screen.findByRole('button', { name: 'Cancel this attempt' })
  await waitFor(() => expect(cancel).toBeEnabled())
  await user.click(cancel)
  await waitFor(() => expect(client.cancel).toHaveBeenCalledTimes(1))
  expect(client.cancel.mock.calls[0].slice(0, 3)).toEqual([
    batchId,
    jobId,
    { expected_revision: '2', attempt_id: attemptId },
  ])
  const noAction = structuredClone(stale)
  // A legacy state fallback would allow queued cancellation; explicit server false must win.
  noAction.jobs[0].state = 'queued'
  noAction.jobs[0].can_cancel = false
  await act(() =>
    mounted.cache.setQueryData(serverQueryKey(scope, 'processing', batchId), noAction),
  )
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Cancel this attempt' })).not.toBeInTheDocument(),
  )
  expect(client.cancel).toHaveBeenCalledTimes(1)
})

test.each([
  ['refused', new IntakeRequestError(409, 'attempt_terminal'), /already finished.*Current status/],
  ['with no answer', new TypeError('Failed to fetch'), /^Command not confirmed and current/],
])('a cancel %s whose refresh then fails says which', async (_name, failure, words) => {
  const user = userEvent.setup()
  const client = clientFixture()
  client.cancel.mockImplementationOnce(() => {
    client.read.mockRejectedValue(new Error('read failed'))
    return Promise.reject(failure)
  })
  mount(client)
  const cancel = await screen.findByRole('button', { name: 'Cancel this attempt' })
  await waitFor(() => expect(cancel).toBeEnabled())
  await user.click(cancel)
  expect(await screen.findByText(words)).toBeVisible()
})

test('only live lots are offered for a new attempt', async () => {
  const part = { id: 'a0000000-0000-4000-8000-0000000000aa', label: 'A Part' }
  mount(clientFixture(), undefined, {
    ...batch,
    parts: [part] as typeof batch.parts,
  })
  const choices = await screen.findByRole('group', { name: /Select saved subjects/ })
  expect(within(choices).getByRole('checkbox', { name: 'Packet A' })).toBeEnabled()
  expect(within(choices).queryByRole('checkbox', { name: 'A Part' })).toBeNull()
})

test('more lots than one start may name can’t be queued, and it says how many can', async () => {
  const user = userEvent.setup()
  const lots = Array.from({ length: 21 }, (_, index) => ({
    ...batch.lots[0],
    id: `a0000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
    label: `Lot ${index}`,
  }))
  const client = clientFixture()
  mount(client, undefined, { ...batch, lots })
  const boxes = await screen.findAllByRole('checkbox', { name: /^Lot \d+$/ })
  boxes.forEach((box) => fireEvent.click(box))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  await waitFor(() =>
    expect(queue).toHaveAccessibleDescription('Choose at most 20 lots at a time.'),
  )
  await user.click(queue)
  expect(client.start).not.toHaveBeenCalled()

  await user.click(boxes[0])
  await waitFor(() => expectAvailable(queue))
})

test('a start blocked by an update says so, unless an earlier send of it got no answer', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  client.start
    .mockRejectedValueOnce(new WritesBlocked('update_required'))
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(new WritesBlocked('update_required'))
    .mockRejectedValueOnce(new IntakeRequestError(409, 'match_waiting'))
  mount(client)
  await user.click(await screen.findByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  const words = [/reload the page/, /not confirmed/, /not confirmed/, /^Nothing selected can start/]
  for (const [index, said] of words.entries()) {
    await waitFor(() => expectAvailable(queue))
    await user.click(queue)
    await waitFor(() => expect(client.start).toHaveBeenCalledTimes(index + 1))
    expect(await screen.findByText(said)).toBeVisible()
  }
  // The first was never sent, so only the sends after it repeat one key.
  const keys = client.start.mock.calls.map((call) => call[2])
  expect(new Set(keys.slice(1)).size).toBe(1)
})

test('a first visit shows the Processing skeleton, not a reading line', async () => {
  const client = clientFixture()
  const fresh = deferredRead()
  client.read.mockReturnValueOnce(fresh.promise)
  mount(client)

  expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Loading')
  expect(screen.queryByText(/Reading retained processing state/)).not.toBeInTheDocument()
  await act(async () => {
    fresh.resolve(snapshot)
    await fresh.promise
  })
  expect((await screen.findAllByText(/How many are in Packet A\?/)).length).toBeGreaterThan(0)
  expect(screen.queryByText('Loading')).not.toBeInTheDocument()
})

test('a return visit shows the cached page with no banner; commands say “Updating…” until the read lands', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const cache = createServerQueryClient()
  cache.setQueryData(serverQueryKey(scope, 'processing', batchId), snapshot)
  const fresh = deferredRead()
  client.read.mockReturnValueOnce(fresh.promise)
  mount(client, cache)

  await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  expect(screen.queryByText(/Verifying/)).not.toBeInTheDocument()
  expect(screen.queryByRole('status', { name: /Verifying/ })).not.toBeInTheDocument()
  expect(queue).toHaveAttribute('aria-disabled', 'true')
  expect(queue).toHaveAccessibleDescription('Updating…')
  await user.click(queue)
  expect(client.start).not.toHaveBeenCalled()

  await act(async () => {
    fresh.resolve(snapshot)
    await fresh.promise
  })
  await waitFor(() => expect(queue).not.toHaveAttribute('aria-disabled'))
  expect(queue).toBeEnabled()
})

function mountPause(client: ProcessingClient, cache: QueryClient, pause: () => Promise<undefined>) {
  return render(
    <ServerStateProvider scope={scope} client={cache}>
      <ApiClientsProvider
        value={{
          agents: {
            sessions: vi.fn(async () =>
              sessionList({ paused_batch_ids: [], paused_truncated: true }),
            ),
            settings: vi.fn(async () => agentSettings('1', null, { session_concurrency: 1 })),
            pause: vi.fn(pause),
          },
        }}
      >
        <ProcessingWorkspace
          batch={batch}
          client={client}
          view="overview"
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )
}

test('Pause waits for a read started after the last live hint, and is checked again when pressed', async () => {
  const user = userEvent.setup()
  const running = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], session_state: 'running' as const }],
  }
  const client = { ...clientFixture(), read: vi.fn().mockResolvedValue(running) }
  const cache = createServerQueryClient()
  const pause = vi.fn(async () => undefined)
  mountPause(client, cache, pause)
  const button = await screen.findByRole('button', { name: 'Pause all' })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  const registry = freshReads(cache)
  const key = serverQueryKey(scope, 'processing', batchId)

  // A hint arrives: during the reconciliation delay the settled read predates it.
  // The page polls by itself, and a poll that lands would rightly free Pause, so reads are held.
  const reconciled = deferredRead()
  client.read.mockReturnValue(reconciled.promise)
  act(() => registry.noteHint())
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button).toHaveAccessibleDescription('Updating…')
  await user.click(button)
  expect(pause).not.toHaveBeenCalled()

  // Reconciliation queued behind a read that started before the hint: that read is not enough.
  const before = deferredRead()
  client.read.mockReturnValueOnce(before.promise)
  act(() => {
    void cache.refetchQueries({ queryKey: key })
  })
  act(() => registry.noteHint())
  await act(async () => {
    before.resolve(running)
    await before.promise
  })
  expect(button).toHaveAttribute('aria-disabled', 'true')

  // The reconciliation's own read lands, and Pause is available again.
  reconciled.resolve(running)
  await act(async () => {
    await cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))

  // A hint between the last render and the press is caught when pressed.
  client.read.mockReturnValue(deferredRead().promise)
  await act(async () => {
    registry.noteHint()
    button.click()
  })
  expect(pause).not.toHaveBeenCalled()
  // Nothing was sent, so nothing failed: the press waits quietly.
  expect(screen.queryByText(/Pausing failed/)).not.toBeInTheDocument()
  expect(button).toHaveAccessibleDescription('Updating…')
})

test('Resume waits for a read started after the last live hint, and is checked again when pressed', async () => {
  const user = userEvent.setup()
  const paused = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], session_state: 'running' as const }],
    paused: true as const,
  }
  const client = { ...clientFixture(), read: vi.fn().mockResolvedValue(paused) }
  const cache = createServerQueryClient()
  const pause = vi.fn(async () => undefined)
  mountPause(client, cache, pause)
  const button = await screen.findByRole('button', { name: 'Resume' })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))

  // Held, so the page's own poll can't free Resume before the press.
  const reconciled = deferredRead()
  client.read.mockReturnValue(reconciled.promise)
  act(() => freshReads(cache).noteHint())
  expect(button).toHaveAccessibleDescription('Updating…')
  await user.click(button)
  expect(pause).not.toHaveBeenCalled()

  reconciled.resolve(paused)
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', batchId) })
  })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  await user.click(button)
  await waitFor(() => expect(pause).toHaveBeenCalledWith(batchId, false))
})

test('the overview bar stops moving while a read from before the last live hint is shown', async () => {
  const working = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], state: 'running' as const, session_state: 'running' as const }],
  }
  const client = { ...clientFixture(), read: vi.fn().mockResolvedValue(working) }
  const cache = createServerQueryClient()
  const { container } = mountPause(client, cache, async () => undefined)

  const animated = () => container.querySelectorAll('[data-animated="true"]')

  await waitFor(() => expect(animated()).toHaveLength(1))

  act(() => freshReads(cache).noteHint())
  expect(animated()).toHaveLength(0)

  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', batchId) })
  })
  await waitFor(() => expect(animated()).toHaveLength(1))
})

test('a session row’s status line reads Updating… until the session list is read after a status hint', async () => {
  const cache = createServerQueryClient()
  const sessions = vi.fn(async () =>
    sessionList({
      sessions: [
        sessionRow({
          job_id: jobId,
          batch_id: batchId,
          subject_id: subjectId,
          stage: 'images',
          state: 'running',
          session_state: 'running',
          latest_status: { text: 'Cropping the packet', at: '2026-11-06T01:00:00.000Z' },
        }),
      ],
    }),
  )
  render(
    <ServerStateProvider scope={scope} client={cache}>
      <ApiClientsProvider
        value={{
          agents: {
            sessions,
            settings: vi.fn(async () => agentSettings('1', null, { session_concurrency: 1 })),
            pause: vi.fn(async () => undefined),
          },
        }}
      >
        <ProcessingWorkspace
          batch={batch}
          client={clientFixture() as ProcessingClient}
          view="overview"
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )
  expect(await screen.findByText('Cropping the packet')).toBeInTheDocument()

  act(() => freshReads(cache).noteHint(() => ({ command: false, display: true })))
  const line = screen.getByText(/Cropping the packet/)
  expect(line).toHaveTextContent('Cropping the packet · Updating…')
  expect(line).toHaveAttribute('aria-busy', 'true')

  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(scope, 'agent-sessions') })
  })
  await waitFor(() =>
    expect(screen.getByText(/Cropping the packet/)).not.toHaveTextContent('Updating…'),
  )
})

/** What `LiveUpdates` does for a hint: cancel through the registry, then invalidate the scope. */
async function reconcileScope(cache: QueryClient) {
  await act(async () => {
    await cancelVerified(cache, { queryKey: serverQueryKey(scope) }, { silent: true })
    void cache.invalidateQueries({ queryKey: serverQueryKey(scope) })
  })
}

test('a live update that cancels the read after an answer shows nothing once its replacement lands', async () => {
  const user = userEvent.setup()
  const client = clientFixture()
  const { cache } = mount(client)
  const field = await screen.findByLabelText('Quantity')
  const answered = structuredClone(snapshot)
  answered.capture_revision = '9'
  answered.jobs[0].questions[0].state = 'answered'
  const afterAnswer = deferredRead()
  const replacement = deferredRead()
  client.read.mockReturnValueOnce(afterAnswer.promise).mockReturnValueOnce(replacement.promise)
  await user.type(field, '37')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
  await waitFor(() => expect(client.answer).toHaveBeenCalled())
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))

  await reconcileScope(cache)
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(3))
  await act(async () => {
    afterAnswer.resolve(snapshot)
    replacement.resolve(answered)
  })
  await waitFor(() =>
    expect(cache.getQueryData(serverQueryKey(scope, 'processing', batchId))).toEqual(answered),
  )
  expect(screen.queryByText(/current status is unavailable/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Saved\. Showing the last status/)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a confirmed answer whose read fails says it was saved, as the only banner, until a read lands', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date(2026, 10, 25, 13, 12))
  const user = userEvent.setup()
  const client = clientFixture()
  const { cache } = mount(client)
  const field = await screen.findByLabelText('Quantity')
  const queue = screen.getByRole('button', { name: 'Queue new processing attempts' })
  vi.setSystemTime(new Date(2026, 10, 25, 13, 20))
  client.read.mockRejectedValueOnce(new Error('read_unavailable'))
  await user.type(field, '37')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))

  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
  const saved = await screen.findByText(/Saved\. Showing the last status from/)
  expect(saved.closest('[role="status"]')).toHaveTextContent(
    `Saved. Showing the last status from ${clock.format(
      new Date(2026, 10, 25, 13, 12),
    )} until it can be read again.`,
  )
  expect(screen.queryByText(/Processing status unavailable/)).not.toBeInTheDocument()
  expect(screen.queryByText(/current status is unavailable/)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expectUnavailable(queue)

  // A cache write is not a read; a read that lands clears it.
  act(() => {
    cache.setQueryData(serverQueryKey(scope, 'processing', batchId), snapshot)
  })
  expect(screen.getByText(/Saved\. Showing the last status from/)).toBeInTheDocument()
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', batchId) })
  })
  await waitFor(() =>
    expect(screen.queryByText(/Saved\. Showing the last status/)).not.toBeInTheDocument(),
  )
  expect(screen.queryByText(/Processing status unavailable/)).not.toBeInTheDocument()
})
