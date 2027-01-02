import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { focusManager, type QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import {
  validate,
  type BatchAttentionDto,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  batchRecords,
  nextCapture,
} from '@invimport/contracts/testing'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import type { CatalogueClient } from '#/catalogue/types'
import type { ManualClient } from '#/manual/types'
import type { MediaClient } from '#/media/types'
import type { ProcessingClient } from '#/processing/types'
import type { RecordsClient } from '#/records/useBatchRecords'
import { createServerQueryClient } from '#/queries/client'
import { cancelVerified, freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { RetainedPollIntervalContext, UpdateHealthContext } from '#/context'
import { recordCatalogue } from '#/components/capture/fixtures/record-catalogue'
import { deferred } from '#/test/deferred'
import { observationOf, supplier } from '#/test/inventree-picks'
import { pickOption, pickerText } from '#/test/picker'
import { open, readBatch } from '#/test/records-stage'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

const batchId = '10000000-0000-4000-8000-000000000001'
const lotId = '20000000-0000-4000-8000-000000000002'
const jobId = '30000000-0000-4000-8000-000000000003'
const attemptId = '40000000-0000-4000-8000-000000000004'
const questionId = '50000000-0000-4000-8000-000000000005'
const cursor = { stream_id: 'b0000000-0000-4000-8000-000000000002', sequence: '8' }
const saved = captureSnapshot({
  id: batchId,
  source_id: '90000000-0000-4000-8000-000000000009',
  title: 'Packet questions',
  revision: '8',
  actor_id: fixtureScope.actorId,
  target_context_id: fixtureScope.targetContextId,
  // The batch's creation note and the lot's `add_lot` note (`note` in `capture/capture.service.ts`).
  notes: [
    captureNote({ actor_id: fixtureScope.actorId }),
    captureNote({
      id: '60000000-0000-4000-8000-000000000006',
      subject_id: lotId,
      actor_id: fixtureScope.actorId,
    }),
  ],
  lots: [
    captureLot({
      id: lotId,
      revision: '3',
      contribution_key: 'a0000000-0000-4000-8000-000000000001',
    }),
  ],
  cursor,
})
// The quantity answer publishes its Capture edit, which raises the batch and its lot (`lot` in
// `capture/capture.service.ts`), and a `processing_changed` event (`processing/questions/answers.service.ts`); a title
// edit (`settings`) then commits one more.
const answered = nextCapture(
  nextCapture(saved, { events: 2, batch: 1, lots: { [lotId]: 1 } }, (read) => ({
    ...read,
    updated_at: '2026-11-02T00:01:00.000Z',
    lots: read.lots.map((lot) => ({ ...lot, quantity: { mode: 'set', value: '37' } })),
  })),
  { events: 1, batch: 1 },
  (read) => ({
    ...read,
    updated_at: '2026-11-02T00:02:00.000Z',
    title: 'Packet questions, answered',
  }),
)

function question(id: string, prompt: string) {
  return {
    id,
    job_id: jobId,
    attempt_id: attemptId,
    input_sha256: 'a'.repeat(64),
    revision: '1',
    state: 'open' as const,
    subject_id: lotId,
    schema_version: 'bench-intake-question/2' as const,
    fields: ['quantity' as const],
    reason: 'The label is unclear.',
    steps: [
      {
        id: 'count',
        prompt: prompt,
        assumption: 'Ten, as the label says.',
        answer: { kind: 'number' as const },
      },
    ],
  }
}

const secondQuestionId = '50000000-0000-4000-8000-000000000006'
const processing: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  archived: false,
  cursor,
  jobs: [
    {
      id: jobId,
      subject_id: lotId,
      stage: 'examine',
      revision: '2',
      state: 'waiting_for_user',
      attempt_id: attemptId,
      input_sha256: 'a'.repeat(64),
      attempt_number: '1',
      qualification: 'fixture_only',
      can_cancel: true,
      proposals: [],
      questions: [
        question(questionId, 'How many are in Packet A?'),
        question(secondQuestionId, 'How many spares came with Packet A?'),
      ],
    },
  ],
}

let cache: QueryClient

// TODO(#742): the receipt keeps the old attempt and the read never advances after an answer.
function processingClient() {
  return {
    read: vi.fn(async () => processing),
    start: vi.fn(),
    cancel: vi.fn(),
    answer: vi.fn(async () => ({
      answer_id: 'c0000000-0000-4000-8000-000000000003',
      question_id: questionId,
      attempt_id: attemptId,
      capture_revision: '9',
      command_id: 'd0000000-0000-4000-8000-000000000004',
    })),
  } satisfies ProcessingClient
}

function mount(
  read: Client['read'],
  route = `${batchId}/processing/examine/${questionId}`,
  poll: number | false = false,
) {
  // What is typed saves itself on a slow run; that save stays unanswered.
  const edit = vi.fn(() => new Promise<never>(() => undefined))
  const client = { read: vi.fn(read), edit } as unknown as Client
  const processingRead = processingClient()

  const ui = (at: string) => (
    <Batch
      id={batchId}
      client={client}
      manual={{} as ManualClient}
      route={at}
      onDirtyChange={vi.fn()}
    />
  )

  // By default a connected live channel: Capture reads on hints and recovery, not on a poll.
  const live = (at: string) => (
    <RetainedPollIntervalContext.Provider value={poll}>
      {ui(at)}
    </RetainedPollIntervalContext.Provider>
  )

  const view = render(live(route), { cache, clients: { processing: processingRead } })
  return {
    client,
    processing: processingRead,
    show: (at: string) => view.rerender(live(at)),
  }
}

/** What `LiveUpdates` does for a hint: cancel through the registry, then invalidate the scope. */
async function reconcile() {
  await act(async () => {
    await cancelVerified(cache, { queryKey: serverQueryKey(fixtureScope) }, { silent: true })
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
  })
}

async function answerFirstQuestion() {
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText('Quantity'), '37')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
}

function noReloadMessage() {
  expect(screen.queryByText(/Saved values still unavailable/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Discard/ })).not.toBeInTheDocument()
}

// Check the snapshots at setup so the first reload measures the interaction after compilation.
beforeAll(() => {
  validate('CaptureSnapshot', saved)
  validate('ProcessingSnapshot', processing)
})

beforeEach(() => {
  sessionStorage.clear()
  cache = createServerQueryClient()
})

afterEach(() => {
  vi.useRealTimers()
  sessionStorage.clear()
})

test('a reload a live update cancels and replaces shows nothing, on any tab, and shows the new values', async () => {
  const reload = deferred<CaptureSnapshotDto>()
  const replacement = deferred<CaptureSnapshotDto>()
  const reads = [async () => saved, () => reload.promise, () => replacement.promise]
  const { client, show } = mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()

  await answerFirstQuestion()
  // The reload after the answer is in flight when the answer's live update arrives.
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))
  await reconcile()
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(3))
  await act(async () => {
    reload.resolve(saved)
    replacement.resolve(answered)
  })
  await waitFor(() =>
    expect(cache.getQueryData(serverQueryKey(fixtureScope, 'capture', batchId))).toEqual(answered),
  )

  noReloadMessage()
  expect(screen.queryByText(/current status is unavailable/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Current capture is unavailable/)).not.toBeInTheDocument()
  expect(
    await screen.findByRole('heading', { name: 'Packet questions, answered' }),
  ).toBeInTheDocument()
  // The batch's notice would follow the operator to every tab; there is none.
  show(batchId)
  noReloadMessage()
  show(`${batchId}/review/map`)
  noReloadMessage()
})

test('a replaced reload whose replacement fails reports the saved values unavailable, calmly', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 25, 13, 12))
  const reload = deferred<CaptureSnapshotDto>()
  const replacement = deferred<CaptureSnapshotDto>()
  const reads = [async () => saved, () => reload.promise, () => replacement.promise]
  const { client } = mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()

  await answerFirstQuestion()
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))
  vi.setSystemTime(new Date(2026, 10, 25, 13, 20))
  await reconcile()
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(3))
  await act(async () => replacement.reject(new Error('server_unreachable')))

  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
  const notice = await screen.findByRole('status', { name: '' })
  await waitFor(() =>
    expect(
      screen.getByText(/Couldn’t load the latest values/).closest('[role="status"]'),
    ).toHaveTextContent(
      `Couldn’t load the latest values. Showing what was loaded at ${clock.format(
        new Date(2026, 10, 25, 13, 12),
      )}. Trying again…`,
    ),
  )
  expect(notice).toBeDefined()
  expect(screen.getByRole('button', { name: 'Try now' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Discard/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('the notice stays through a cache write, and clears once a network read lands', async () => {
  const user = userEvent.setup()
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [
    async () => saved,
    async () => {
      throw new Error('server_unreachable')
    },
  ]
  const { client } = mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()

  await answerFirstQuestion()
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()
  // An acknowledgement written into the cache is not a read of the server.
  await act(async () => {
    cache.setQueryData(serverQueryKey(fixtureScope, 'capture', batchId), answered)
  })
  expect(screen.getByText(/Couldn’t load the latest values/)).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Try now' }))
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
  expect(client.read).toHaveBeenCalledTimes(3)
  // Nothing was edited, so the read is adopted.
  expect(screen.getByRole('heading', { name: 'Packet questions, answered' })).toBeInTheDocument()
})

test('a background read clears the notice too', async () => {
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [
    async () => saved,
    async () => {
      throw new Error('server_unreachable')
    },
  ]
  mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()

  await answerFirstQuestion()
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
})

test('the notice reads again every 5 s and clears itself once a read works', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let failing = true
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [async () => saved]
  const { client } = mount(async () => {
    const next = reads.shift()
    if (next) {
      return next()
    }
    if (failing) {
      throw new Error('server_unreachable')
    }
    return answered
  })
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await user.type(await screen.findByLabelText('Quantity'), '37')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()
  const failedReads = vi.mocked(client.read).mock.calls.length

  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(client.read).toHaveBeenCalledTimes(failedReads + 1)
  expect(screen.getByText(/Couldn’t load the latest values/)).toBeInTheDocument()

  failing = false
  await act(() => vi.advanceTimersByTimeAsync(5000))
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('heading', { name: 'Packet questions, answered' })).toBeInTheDocument()
  // No more reads once it works.
  const settledReads = vi.mocked(client.read).mock.calls.length
  await act(() => vi.advanceTimersByTimeAsync(15000))
  expect(client.read).toHaveBeenCalledTimes(settledReads)
})

test.each([
  ['live', false, 5_000],
  ['live but not for every batch', 15_000, 5_000],
  ['lost', 2_000, 2_000],
] as const)(
  'while Capture can’t be read, one timer reads it again, with updates %s',
  async (_, poll, every) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let failing = false
    const starts: number[] = []
    mount(
      async () => {
        starts.push(Date.now())
        if (failing) {
          throw new Error('server_unreachable')
        }
        return saved
      },
      `${batchId}/capture`,
      poll,
    )
    await screen.findByLabelText('Batch title')
    failing = true
    await act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
    })
    expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()

    starts.length = 0
    await act(() => vi.advanceTimersByTimeAsync(4 * every + 500))
    expect(starts).toHaveLength(4)
    const gaps = starts.slice(1).map((at, index) => at - starts[index])
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(every)
    }
  },
)

test('a failed Capture read is retried while another browser tab is in front', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => focusManager.setFocused(undefined))
  let failing = false
  const { client } = mount(async () => {
    if (failing) {
      throw new Error('server_unreachable')
    }
    return saved
  })
  await screen.findByRole('heading', { name: 'Packet questions' })
  failing = true
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()

  act(() => focusManager.setFocused(false))
  const reads = vi.mocked(client.read).mock.calls.length
  failing = false
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(client.read).toHaveBeenCalledTimes(reads + 1)
  await waitFor(() => expect(screen.queryByText(/Couldn’t load the latest values/)).toBeNull())
})

test('an outage that ends with nothing changed leaves later changes to the page’s own rules', async () => {
  const user = userEvent.setup()
  let failing = false
  let current = saved
  mount(async () => {
    if (failing) {
      throw new Error('server_unreachable')
    }
    return current
  }, `${batchId}/capture`)
  const title = await screen.findByLabelText('Batch title')

  const readAgain = () =>
    act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
    })

  failing = true
  await readAgain()
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()
  failing = false
  await readAgain()
  await waitFor(() => expect(screen.queryByText(/Couldn’t load the latest values/)).toBeNull())

  await user.type(title, ' draft')
  current = answered
  await readAgain()
  expect(screen.getByLabelText('Batch title')).toHaveValue('Packet questions draft')
})

test('an automatic retry that works while a draft is unsaved clears the notice and keeps the draft and its revision', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let failing = true
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [async () => saved]
  const { show } = mount(async () => {
    const next = reads.shift()
    if (next) {
      return next()
    }
    if (failing) {
      throw new Error('server_unreachable')
    }
    return answered
  })
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await user.type(await screen.findByLabelText('Quantity'), '37')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()

  // An answer draft for the other question: unsaved work its form doesn't name.
  show(`${batchId}/processing/examine/${secondQuestionId}`)
  const draft = await screen.findByLabelText('Quantity')
  await user.type(draft, '4')
  await waitFor(() =>
    expect(
      screen.getByText(/Couldn’t load the latest values/).closest('[role="status"]'),
    ).toHaveTextContent('Couldn’t load the latest values. Your unsaved changes are kept.'),
  )
  expect(screen.queryByRole('button', { name: 'Discard my changes' })).not.toBeInTheDocument()

  failing = false
  await act(() => vi.advanceTimersByTimeAsync(5000))
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
  // Read but not adopted, which would remount the form; only the header names the newest read.
  expect(screen.getByLabelText('Quantity')).toHaveValue('4')
  expect(screen.getByRole('heading', { name: 'Packet questions, answered' })).toBeInTheDocument()
  expect(cache.getQueryData(serverQueryKey(fixtureScope, 'capture', batchId))).toEqual(answered)
})

test('Processing’s saved status outlives the remount after a reload that works', async () => {
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [async () => saved]
  const { processing: processingRead } = mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()
  processingRead.read.mockRejectedValue(new Error('processing_unreachable'))

  await answerFirstQuestion()
  // The batch's reload works and re-keys Processing; its own read still fails.
  expect(
    await screen.findByRole('heading', { name: 'Packet questions, answered' }),
  ).toBeInTheDocument()
  expect(await screen.findByText(/Saved\. Showing the last status from/)).toBeInTheDocument()
  expect(screen.queryByText(/Processing status unavailable/)).not.toBeInTheDocument()
  noReloadMessage()
})

test('the reload after an answer reads afresh rather than joining a read from before it', async () => {
  const before = deferred<CaptureSnapshotDto>()
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [async () => saved, () => before.promise]
  const { client } = mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()
  // A background read starts before the answer and is still running when it is saved.
  act(() => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))

  await answerFirstQuestion()
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(3))
  await act(async () => before.resolve(saved))
  expect(
    await screen.findByRole('heading', { name: 'Packet questions, answered' }),
  ).toBeInTheDocument()
  noReloadMessage()
})

test('the reload after an answer keeps its read verified for commands', async () => {
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [async () => saved]
  mount(() => (reads.shift() ?? (async () => answered))())
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()

  await answerFirstQuestion()
  expect(
    await screen.findByRole('heading', { name: 'Packet questions, answered' }),
  ).toBeInTheDocument()
  const key = serverQueryKey(fixtureScope, 'capture', batchId)
  expect(cache.getQueryData(key)).toEqual(answered)
  expect(freshReads(cache).verified(key, 0)).toBe(true)
})

test('a read that works at the revision shown clears the notice without remounting the page', async () => {
  const user = userEvent.setup()
  let failing = false
  const reads: (() => Promise<CaptureSnapshotDto>)[] = [async () => saved]
  const { processing: processingRead } = mount(async () => {
    const next = reads.shift()
    if (next) {
      return next()
    }
    if (failing) {
      throw new Error('server_unreachable')
    }
    return saved
  })
  expect(await screen.findByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()
  failing = true
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  expect(await screen.findByText(/Couldn’t load the latest values/)).toBeInTheDocument()
  const processingReads = processingRead.read.mock.calls.length

  failing = false
  await user.click(screen.getByRole('button', { name: 'Try now' }))
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
  // Processing kept its mount: no new read of its own.
  expect(processingRead.read).toHaveBeenCalledTimes(processingReads)
})

test('an untracked older batch on a truncated live channel polls Capture every 15 s and updates a clean view', async () => {
  vi.useFakeTimers()
  try {
    const client = {
      read: vi.fn().mockResolvedValueOnce(saved).mockResolvedValueOnce(answered),
    } as unknown as Client
    render(
      <UpdateHealthContext.Provider
        value={{ state: 'live', observedAt: Date.now(), truncated: true }}
      >
        <RetainedPollIntervalContext.Provider value={15_000}>
          <Batch
            id={batchId}
            client={client}
            manual={{} as ManualClient}
            route={`${batchId}/capture`}
            onDirtyChange={vi.fn()}
          />
        </RetainedPollIntervalContext.Provider>
      </UpdateHealthContext.Provider>,
      { cache, clients: { processing: processingClient() } },
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByRole('heading', { name: 'Packet questions' })).toBeInTheDocument()
    expect(client.read).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(client.read).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('heading', { name: 'Packet questions, answered' })).toBeInTheDocument()
    const adopted = cache.getQueryData<CaptureSnapshotDto>(
      serverQueryKey(fixtureScope, 'capture', batchId),
    )
    expect(adopted).toEqual(answered)
    // The poll adopts the server's later read: its revision and its stream head both moved.
    expect(BigInt(adopted!.revision)).toBe(BigInt(saved.revision) + 2n)
    expect(BigInt(adopted!.cursor.sequence)).toBe(BigInt(saved.cursor.sequence) + 3n)
  } finally {
    vi.useRealTimers()
  }
})

test('an untracked older batch keeps the Map badge fresh across Map -> Records on a truncated channel', async () => {
  vi.useFakeTimers()
  try {
    const baseMedia: MediaSnapshotDto = {
      batch_id: batchId,
      revision: '9',
      evidence: [
        {
          id: '60000000-0000-4000-8000-000000000006',
          label: 'Stray photo',
          group_id: null,
          linked_subject_ids: [],
          // An upload stores its original version in the same transaction, queued for decoding.
          versions: [
            {
              id: '61000000-0000-4000-8000-000000000006',
              evidence_id: '60000000-0000-4000-8000-000000000006',
              kind: 'original',
              digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              byte_size: '2048',
              media_type: 'image/jpeg',
              state: 'queued',
              decoder_build: null,
              recipe: null,
              pages: [],
            },
          ],
        },
      ],
      attachments: [],
      groups: [],
      derivations: [],
    }
    const unlinkedMedia: MediaSnapshotDto = baseMedia
    validate('MediaSnapshot', unlinkedMedia)
    const linkedMedia: MediaSnapshotDto = {
      ...baseMedia,
      revision: '10',
      evidence: [{ ...baseMedia.evidence[0], linked_subject_ids: [lotId] }],
    }
    validate('MediaSnapshot', linkedMedia)
    const recordsSnapshot = batchRecords(saved)
    const emptyStep = {
      questions: 0,
      failed: 0,
      jobs: 0,
      ready: 0,
      running: 0,
      waiting: 0,
      queued: 0,
      ready_lots: 0,
    }
    const attentionSnapshot: BatchAttentionDto = {
      batch_id: batchId,
      revision: saved.revision,
      processing: {
        questions: 0,
        failed: 0,
        running: 0,
        lots: 0,
        paused: false,
        steps: {
          examine: emptyStep,
          research: emptyStep,
          images: emptyStep,
        },
      },
      review: { to_check: 1, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
      changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
      items: [],
      items_truncated: false,
    }
    validate('BatchAttention', attentionSnapshot)

    let currentMedia = unlinkedMedia
    const mediaSnapshot = vi.fn(async () => currentMedia)
    const mediaClient = {
      snapshot: mediaSnapshot,
      edit: vi.fn(),
      upload: vi.fn(),
      removalImpact: vi.fn(),
    } as unknown as MediaClient
    const recordsClient = {
      read: vi.fn(async () => recordsSnapshot),
    } as unknown as RecordsClient
    const attentionClient = {
      read: vi.fn(async () => attentionSnapshot),
    }
    const client = {
      read: vi.fn(async () => saved),
    } as unknown as Client

    const providers = (route: string) => (
      <UpdateHealthContext.Provider
        value={{ state: 'live', observedAt: Date.now(), truncated: true }}
      >
        <RetainedPollIntervalContext.Provider value={15_000}>
          <Batch
            id={batchId}
            client={client}
            manual={{} as ManualClient}
            route={route}
            onDirtyChange={vi.fn()}
          />
        </RetainedPollIntervalContext.Provider>
      </UpdateHealthContext.Provider>
    )

    const { rerender } = render(providers(`${batchId}/review/map`), {
      cache,
      clients: {
        attention: attentionClient,
        processing: processingClient(),
        media: mediaClient,
        records: recordsClient,
      },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByRole('link', { name: /Map.*1 unused file/ })).toBeInTheDocument()

    // Switch to Records (which mounts no media reader of its own), with Capture revision unchanged.
    rerender(providers(`${batchId}/review/records`))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    const callsOnRecords = mediaSnapshot.mock.calls.length
    expect(screen.getByRole('link', { name: /Map.*1 unused file/ })).toBeInTheDocument()

    // Another tab links the stray file via a media-only edit with no live hint on the truncated channel.
    currentMedia = linkedMedia
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })

    expect(mediaSnapshot.mock.calls.length).toBeGreaterThan(callsOnRecords)
    expect(screen.getByRole('link', { name: /^Map$/ })).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('a cold Capture mount whose first read a hint overtook stays read-only until a verified read lands', async () => {
  const captureKey = serverQueryKey(fixtureScope, 'capture', batchId)
  const reads = [
    deferred<CaptureSnapshotDto>(),
    deferred<CaptureSnapshotDto>(),
    deferred<CaptureSnapshotDto>(),
  ]
  const read = vi.fn()
  for (const next of reads) {
    read.mockReturnValueOnce(next.promise)
  }
  mount(read, `${batchId}/capture`)
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))

  // A hint cancels the cold read; its replacement starts, and a second hint overtakes that.
  act(() => freshReads(cache).noteHint())
  act(() => {
    void cache.invalidateQueries({ queryKey: captureKey })
  })
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  act(() => freshReads(cache).noteHint())
  await act(async () => reads[1].resolve(saved))

  // Cached, but not accepted as the editable snapshot.
  expect(cache.getQueryData(captureKey)).toEqual(saved)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  expect(screen.getByText('Showing saved data while it updates')).toBeInTheDocument()

  act(() => {
    void cache.invalidateQueries({ queryKey: captureKey })
  })
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await act(async () => reads[2].resolve(saved))
  await waitFor(() =>
    expect(screen.queryByText('Showing saved data while it updates')).not.toBeInTheDocument(),
  )
})

test('after the first load, a newer read a hint overtook is shown but never becomes the editable snapshot', async () => {
  const captureKey = serverQueryKey(fixtureScope, 'capture', batchId)
  const reads = [deferred<CaptureSnapshotDto>(), deferred<CaptureSnapshotDto>()]
  const read = vi.fn().mockResolvedValueOnce(saved)
  for (const next of reads) {
    read.mockReturnValueOnce(next.promise)
  }
  mount(read, `${batchId}/capture`)
  expect(await screen.findByLabelText('Batch title')).toHaveValue('Packet questions')

  // A hint's replacement reads revision 9, but a second hint overtakes it before it lands.
  act(() => freshReads(cache).noteHint())
  act(() => {
    void cache.invalidateQueries({ queryKey: captureKey })
  })
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  act(() => freshReads(cache).noteHint())
  await act(async () => reads[0].resolve(answered))
  expect(cache.getQueryData(captureKey)).toEqual(answered)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  expect(screen.getByLabelText('Batch title')).toHaveValue('Packet questions')

  // The verified follow-up is adopted.
  act(() => {
    void cache.invalidateQueries({ queryKey: captureKey })
  })
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await act(async () => reads[1].resolve(answered))
  await waitFor(() =>
    expect(screen.getByLabelText('Batch title')).toHaveValue('Packet questions, answered'),
  )
})

test('choosing a record without access says why, not that the inventory is unavailable', async () => {
  const user = userEvent.setup()
  const observe = vi.fn(async () => {
    throw new IntakeRequestError(401, 'sign_in_required')
  })
  const drawer = {
    kind: 'location',
    pk: '41',
    name: 'Drawer 4',
    description: '',
    path: 'Drawer 4',
    parent_pk: null,
    structural: false,
  }
  const found = {
    model: 'location',
    target_context_id: fixtureScope.targetContextId,
    coverage: { loaded: 1, total: 1, truncated: false },
  }
  const catalogue = {
    candidates: vi.fn(async () => ({ ...found, candidates: [drawer] })),
    search: vi.fn(async (_id: string, _model: string, query: string) => ({
      ...found,
      query,
      results: [drawer],
      exact_id: { status: 'not_requested' },
    })),
  } as unknown as CatalogueClient
  render(
    <Batch
      id={batchId}
      client={{ read: async () => saved, observe } as unknown as Client}
      manual={{} as ManualClient}
      route={`${batchId}/capture`}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { processing: processingClient(), catalogue } },
  )
  await user.type(await screen.findByRole('combobox', { name: 'Default location' }), 'Draw')
  await user.click(await screen.findByRole('option', { name: /Drawer/ }))
  expect(await screen.findByText(/Your session has ended/)).toBeVisible()
  expect(screen.queryByText(/Inventory read unavailable/)).toBeNull()
})

test('a read that fails after another choice was made says nothing', async () => {
  const user = userEvent.setup()
  const slow = deferred<never>()
  const observe = vi.fn(() => slow.promise)
  const drawer = {
    kind: 'location',
    pk: '41',
    name: 'Drawer 4',
    description: '',
    path: 'Drawer 4',
    parent_pk: null,
    structural: false,
  }
  const found = {
    model: 'location',
    target_context_id: fixtureScope.targetContextId,
    coverage: { loaded: 1, total: 1, truncated: false },
  }
  const catalogue = {
    candidates: vi.fn(async () => ({ ...found, candidates: [drawer] })),
    search: vi.fn(async (_id: string, _model: string, query: string) => ({
      ...found,
      query,
      results: [drawer],
      exact_id: { status: 'not_requested' },
    })),
  } as unknown as CatalogueClient
  render(
    <Batch
      id={batchId}
      client={
        { read: async () => saved, observe, edit: () => new Promise(() => {}) } as unknown as Client
      }
      manual={{} as ManualClient}
      route={`${batchId}/capture`}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { processing: processingClient(), catalogue } },
  )
  await user.type(await screen.findByRole('combobox', { name: 'Default location' }), 'Draw')
  await user.click(await screen.findByRole('option', { name: /Drawer/ }))
  await waitFor(() => expect(observe).toHaveBeenCalledOnce())
  await user.type(screen.getByRole('combobox', { name: 'Default location' }), 'Shelf')
  await user.click(await screen.findByRole('option', { name: /New location/ }))
  await act(async () => slow.reject(new IntakeRequestError(503, 'inventory_unavailable')))
  expect(screen.queryByText(/Inventory read unavailable/)).toBeNull()
})

test('a reload that began before a record was read keeps the choice of it', async () => {
  const user = userEvent.setup()
  const mouser = supplier('700', 'Mouser')
  const before = readBatch
  const reload = deferred<CaptureSnapshotDto>()
  const reads = [async () => before, () => reload.promise]
  const slow = deferred<CaptureObservationDto>()
  // Newer than the batch shown, so Records offers the reload.
  const after = nextCapture(before, { events: 1, batch: 1 })
  const recordReads = [async () => batchRecords(before)]
  render(
    // A poll on a slow run would take the read the reload is given.
    <RetainedPollIntervalContext.Provider value={false}>
      <Batch
        id={before.id}
        client={
          { read: vi.fn(() => reads.shift()!()), observe: () => slow.promise } as unknown as Client
        }
        manual={{} as ManualClient}
        route={`${before.id}/review/records`}
        onDirtyChange={vi.fn()}
      />
    </RetainedPollIntervalContext.Provider>,
    {
      cache,
      clients: {
        processing: processingClient(),
        records: {
          read: async () => (recordReads.shift() ?? (async () => batchRecords(after)))(),
        } as unknown as RecordsClient,
        catalogue: recordCatalogue([mouser], before),
      },
    },
  )
  await open(user, /^Parts/, 'Carbon film resistor')
  await pickOption(user, 'Supplier', 'Mouser (#700)')
  act(() => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'records', before.id) })
  })
  await user.click(await screen.findByRole('button', { name: 'Load current values' }))
  await act(async () => slow.resolve(observationOf(mouser, before)))
  expect(pickerText('Supplier')).toBe('Mouser (#700)')
  await act(async () => reload.resolve(after))
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load current values' })).toBeNull(),
  )
  expect(pickerText('Supplier')).toBe('Mouser (#700)')
})
