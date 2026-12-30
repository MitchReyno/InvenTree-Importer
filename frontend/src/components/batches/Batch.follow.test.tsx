import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type {
  CaptureSnapshotDto,
  MediaSnapshotDto,
  OperatorReviewDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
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
  lot,
  manualClient,
  operatorClient,
  operatorLot,
  operatorReview,
} from '#/test/operator-review'
import { waitingHistory } from '#/test/processing-workspace'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

const E = '30000000-0000-4000-8000-000000000007'
const JOB = '70000000-0000-4000-8000-000000000001'
const ATTEMPT = '70000000-0000-4000-8000-000000000002'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

/** A Capture server with a lot added by `agentAddsLot`, and the reads a live hint asks for. */
function mount(tab = 'processing/overview') {
  history.replaceState(null, '', `#${batchId}/${tab}`)
  const cache = createServerQueryClient()
  let current = batch
  let review: OperatorReviewDto = operatorReview

  const client = { read: vi.fn(async () => current), edit: vi.fn() } satisfies Partial<Client>
  const operator = operatorClient()
  vi.mocked(operator.read).mockImplementation(async () => review)

  const processing = {
    read: vi.fn(async () => jobs(current.revision)),
    history: vi.fn(async () => waitingHistory()),
    chat: vi.fn(),
  } as unknown as ProcessingClient

  render(
    <Batch
      id={batchId}
      route={`${batchId}/${tab}`}
      client={client as unknown as Client}
      manual={manualClient()}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { operator, processing } },
  )

  const readAgain = (resource: string) =>
    act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, resource) })
    })

  return {
    client,
    operator,
    readAgain,
    saved: () => current,
    async agentAddsLot({ waitForCapture = true } = {}) {
      current = {
        ...batch,
        revision: '13',
        lots: [...batch.lots, lot(E, 'LED reel', '70000000-0000-4000-8000-000000000013', null)],
      }
      review = {
        ...operatorReview,
        revision: '13',
        lots: [...operatorReview.lots, operatorLot(E, 'LED reel', {})],
      }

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
function jobs(revision: string) {
  return {
    batch_id: batchId,
    capture_revision: revision,
    runner_status: 'fixture_only',
    cursor: batch.cursor,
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
  } as unknown as ProcessingSnapshotDto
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
    new IntakeRequestError(409, 'revision_conflict'),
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

test('Capture gives no count for a photo of a split lot until the review says where it went', async () => {
  const media = {
    snapshot: vi.fn(
      async () =>
        ({
          batch_id: batchId,
          revision: '9',
          groups: [],
          evidence: [
            {
              id: 'photo',
              label: 'Split bag',
              group_id: null,
              linked_subject_ids: [c],
              versions: [],
            },
          ],
          attachments: [],
          derivations: [],
        }) as unknown as MediaSnapshotDto,
    ),
  } as unknown as MediaClient
  const operator = operatorClient()
  const review = deferred<OperatorReviewDto>()
  vi.mocked(operator.read).mockReturnValue(review.promise)
  const split = {
    ...batch,
    lots: batch.lots.map((item) => (item.id === c ? { ...item, retired: true as const } : item)),
  }
  render(
    <Batch
      id={batchId}
      route={`${batchId}/capture`}
      client={{ read: vi.fn(async () => split) } as unknown as Client}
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
