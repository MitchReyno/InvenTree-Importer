import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import {
  validate,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { captureLot, nextCapture } from '@invimport/contracts/testing'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import type { MediaClient } from '#/media/types'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import {
  a,
  batch,
  batchId,
  c,
  d,
  installOperatorReviewTest,
  manualClient,
  operatorClient,
  operatorLot,
  operatorReview,
} from '#/test/operator-review'
import { waitingHistory } from '#/test/processing-workspace'
import { photoEvidence } from '#/test/media-evidence'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

const E = '30000000-0000-4000-8000-000000000007'
const KEY = '70000000-0000-4000-8000-000000000013'
const JOB = '70000000-0000-4000-8000-000000000001'
const ATTEMPT = '70000000-0000-4000-8000-000000000002'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

/** Lot `c` was split, which Capture and the operator review both say. */
const splitBatch: CaptureSnapshotDto = {
  ...batch,
  lots: batch.lots.map((item) => (item.id === c ? { ...item, retired: true as const } : item)),
}

/**
 * A batch server that an agent or the operator changes, and the reads a live hint asks for. A
 * change raises the batch's revision and its event sequence, and the operator review names the
 * same revision (`lockCaptureForEdit` in `intake-server/src/capture/capture.service.ts`).
 */
function mount(tab = 'processing/overview', start: CaptureSnapshotDto = splitBatch) {
  history.replaceState(null, '', `#${batchId}/${tab}`)
  const cache = createServerQueryClient()
  let current = start
  let review: OperatorReviewDto = operatorReview

  const change = (next: (read: CaptureSnapshotDto) => CaptureSnapshotDto) => {
    current = nextCapture(current, { events: 1, batch: 1 }, next)
    review = { ...review, revision: current.revision, cursor: current.cursor }
    return current
  }

  function addLotUnread() {
    change((read) => ({
      ...read,
      lots: [...read.lots, captureLot({ id: E, label: 'LED reel', contribution_key: KEY })],
    }))
    review = { ...review, lots: [...review.lots, operatorLot(E, 'LED reel', {})] }
  }

  const client = { read: vi.fn(async () => current), edit: vi.fn() } satisfies Partial<Client>
  const operator = operatorClient()
  vi.mocked(operator.read).mockImplementation(async () => review)

  const processing = {
    read: vi.fn(async () => jobs(current)),
    history: vi.fn(async () => waitingHistory()),
    chat: vi.fn(),
  } as unknown as ProcessingClient

  const manual = manualClient()

  const page = (route: string) => (
    <Batch
      id={batchId}
      route={`${batchId}/${route}`}
      client={client as unknown as Client}
      manual={manual}
      onDirtyChange={vi.fn()}
    />
  )

  const view = render(page(tab), { cache, clients: { operator, processing } })

  const readAgain = (resource: string) =>
    act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, resource) })
    })

  return {
    client,
    operator,
    readAgain,
    saved: () => current,
    review: () => review,
    show: (route: string) => view.rerender(page(route)),
    retitles: () => change((read) => ({ ...read, title: 'Bench drawer' })),
    resumes: () => change((read) => ({ ...read, archived: false })),
    addLotUnread,
    async agentAddsLot({ waitForCapture = true } = {}) {
      addLotUnread()

      const capture = () =>
        cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture') })

      if (!waitForCapture) {
        await act(async () => void capture())
      }
      await readAgain('operator-review')
      if (waitForCapture) {
        await act(capture)
      }
    },
  }
}

/** One live Research session, for the drawer. */
function jobs({ revision, cursor }: CaptureSnapshotDto) {
  const read: ProcessingSnapshotDto = {
    batch_id: batchId,
    capture_revision: revision,
    runner_status: 'fixture_only',
    cursor,
    jobs: [
      {
        id: JOB,
        subject_id: a,
        stage: 'research',
        revision: '2',
        state: 'waiting_for_user',
        session_state: 'waiting_input',
        attempt_id: ATTEMPT,
        input_sha256: 'a'.repeat(64),
        attempt_number: '1',
        qualification: 'fixture_only',
        proposals: [],
        questions: [],
      },
    ],
  }
  validate('ProcessingSnapshot', read)
  return read
}

const banner = () => screen.queryByText(/The batch has changed|can’t be read right now/)

const instructions = () => screen.findByLabelText('Instructions for the whole batch')

const lots = (count: number) => screen.findAllByText(new RegExp(`${count} lots`))

test('Processing takes a lot an agent adds while it is open', async () => {
  const page = mount()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  expect((await lots(3)).length).toBeGreaterThan(0)

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(banner()).not.toBeInTheDocument()
  expect(field).toBeEnabled()
})

test('nothing is called changed while the newer batch is still being read', async () => {
  const page = mount()
  await lots(3)
  const read = deferred<CaptureSnapshotDto>()
  page.client.read.mockReturnValueOnce(read.promise)
  await page.agentAddsLot({ waitForCapture: false })
  // Its review is here first.
  await waitFor(() => expect(page.operator.read).toHaveBeenCalledTimes(2))
  expect(page.client.read).toHaveBeenCalledTimes(2)
  expect(banner()).not.toBeInTheDocument()

  await act(async () => read.resolve(page.saved()))
  expect((await lots(4)).length).toBeGreaterThan(0)
})

test('an unread review says so, and what is unsaved is kept', async () => {
  const user = userEvent.setup()
  const page = mount()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')
  vi.mocked(page.operator.read).mockRejectedValue(new Error('offline'))
  await page.readAgain('operator-review')
  expect(await screen.findByText(/review can’t be read right now/)).toBeVisible()
  expect(field).toHaveValue('Keep packets apart.')
})

test('unsaved instructions hold the batch, which says to save or discard, and follows once discarded', async () => {
  const user = userEvent.setup()
  const page = mount()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')

  await page.agentAddsLot()
  expect(await screen.findByText(/Save or discard your changes/)).toBeVisible()
  expect(field).toHaveValue('Keep packets apart.')
  expect(field).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Save instructions' })).toBeEnabled()
  expect((await lots(3)).length).toBeGreaterThan(0)

  await user.click(screen.getByRole('button', { name: 'Discard changes' }))
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(banner()).not.toBeInTheDocument()
})

test('instructions saved over a changed batch are refused, and stay typed', async () => {
  const user = userEvent.setup()
  const page = mount()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')
  await page.agentAddsLot()
  vi.mocked(page.operator.instruct).mockRejectedValue(
    new IntakeRequestError(412, 'revision_conflict'),
  )

  await user.click(screen.getByRole('button', { name: 'Save instructions' }))
  expect(await screen.findByText(/The batch changed since these instructions/)).toBeVisible()
  expect(page.operator.instruct).toHaveBeenCalledWith(
    batchId,
    expect.objectContaining({ expected_revision: '12' }),
    expect.any(String),
  )
  expect(field).toHaveValue('Keep packets apart.')
})

test('a session drawer stays open when Processing takes a newer batch', async () => {
  const user = userEvent.setup()
  const page = mount('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(drawer).toBeInTheDocument()
})

test('a newer batch waits for a save with no answer, which is sent again as it was', async () => {
  const user = userEvent.setup()
  const page = mount()
  const reply = deferred<CaptureSnapshotDto>()
  page.client.edit.mockReturnValueOnce(reply.promise)
  await user.click(await screen.findByRole('button', { name: 'Archive batch' }))

  await page.agentAddsLot()
  expect((await lots(3)).length).toBeGreaterThan(0)
  await act(async () => reply.reject(new Error('offline')))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()

  page.client.edit.mockReturnValueOnce(new Promise(() => {}))
  await user.click(screen.getByRole('button', { name: 'Archive batch' }))
  const [first, again] = page.client.edit.mock.calls
  expect(again).toEqual(first)
})

test('a save whose reply lands after a newer read leaves the newer batch to follow', async () => {
  const user = userEvent.setup()
  const page = mount('processing/overview', { ...splitBatch, archived: true })
  const reply = deferred<CaptureSnapshotDto>()
  page.client.edit.mockReturnValueOnce(reply.promise)
  await user.click(await screen.findByRole('button', { name: 'Resume archived batch' }))
  const resumed = page.resumes()
  await page.agentAddsLot()

  await act(async () => reply.resolve(resumed))
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Archive batch' })).toBeVisible()
  await waitFor(() => expect(banner()).not.toBeInTheDocument())
})

test('a read that recovers leaves an unconfirmed save to be sent again as it was', async () => {
  const user = userEvent.setup()
  const page = mount()
  page.client.edit.mockRejectedValueOnce(new Error('offline'))
  await user.click(await screen.findByRole('button', { name: 'Archive batch' }))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()
  page.client.read.mockRejectedValueOnce(new Error('offline'))
  await page.readAgain('capture')
  const retry = await screen.findByRole('button', { name: 'Try now' })
  const reads = page.client.read.mock.calls.length
  page.addLotUnread()
  await user.click(retry)
  await waitFor(() => expect(page.client.read.mock.calls.length).toBeGreaterThan(reads))
  await waitFor(() => expect(retry).not.toBeInTheDocument())

  expect(screen.getByText(/Save not confirmed/)).toBeVisible()
  page.client.edit.mockReturnValueOnce(new Promise(() => {}))
  await user.click(screen.getByRole('button', { name: 'Archive batch' }))
  const [first, again] = page.client.edit.mock.calls
  expect(again).toEqual(first)
})

test('Capture gives no count for a photo of a split lot until the review says where it went', async () => {
  const files: MediaSnapshotDto = {
    batch_id: batchId,
    revision: '9',
    groups: [],
    evidence: [photoEvidence(1, 'Split bag', { linked_subject_ids: [c] })],
    attachments: [],
    derivations: [],
  }
  validate('MediaSnapshot', files)
  const media = { snapshot: vi.fn(async () => files) } as unknown as MediaClient
  const operator = operatorClient()
  const review = deferred<OperatorReviewDto>()
  vi.mocked(operator.read).mockReturnValue(review.promise)
  render(
    <Batch
      id={batchId}
      route={`${batchId}/capture`}
      client={{ read: vi.fn(async () => splitBatch) } as unknown as Client}
      manual={manualClient()}
      onDirtyChange={vi.fn()}
    />,
    { clients: { media, operator } },
  )
  expect((await screen.findAllByText(/Split bag/)).length).toBeGreaterThan(0)
  expect(screen.queryByText(/\b0 lots/)).not.toBeInTheDocument()

  await act(async () => review.resolve(operatorReview))
  expect((await screen.findAllByText(/\b1 lot\b/)).length).toBeGreaterThan(0)
  expect(operatorReview.retired_lots[0].successor_lot_ids).toEqual([d])
})

test('a read that recovers after a move to Processing leaves its drawer open', async () => {
  const user = userEvent.setup()
  const page = mount('review/records')
  await screen.findByRole('button', { name: 'Archive batch' })
  const read = deferred<CaptureSnapshotDto>()
  page.client.read.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(read.promise)
  await page.readAgain('capture')
  await user.click(await screen.findByRole('button', { name: 'Try now' }))

  page.show('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })
  page.addLotUnread()
  await act(async () => read.resolve(page.saved()))
  await page.readAgain('operator-review')
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(drawer).toBeInTheDocument()
})

test('a Capture read after a save leaves the drawer open on Processing', async () => {
  const user = userEvent.setup()
  const page = mount('capture')
  const field = await screen.findByRole('textbox', { name: /instructions/i })
  await waitFor(() => expect(field).toBeEnabled())
  const read = deferred<CaptureSnapshotDto>()
  vi.mocked(page.operator.instruct).mockImplementationOnce(async () => {
    page.retitles()
    page.client.read.mockReturnValueOnce(read.promise)
    return page.review()
  })
  await user.type(field, 'Keep packets apart.')
  await user.tab()
  await waitFor(() => expect(page.client.read).toHaveBeenCalledTimes(2))

  page.show('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })
  await act(async () => read.resolve(page.saved()))
  await page.readAgain('operator-review')
  expect((await screen.findAllByText('Bench drawer')).length).toBeGreaterThan(0)
  expect(drawer).toBeInTheDocument()
})
