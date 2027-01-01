import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import {
  validate,
  type BatchAttentionDto,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import type { MediaClient } from '#/media/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import {
  a,
  b,
  batchId,
  c,
  d,
  installOperatorReviewTest,
  manualClient,
  operatorClient,
  operatorReview,
} from '#/test/operator-review'
import { mountFollowed, observedBatch, observedPhoto, splitBatch } from '#/test/followed-batch'
import { photoEvidence } from '#/test/media-evidence'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

const banner = () => screen.queryByText(/The batch has changed|can’t be read right now/)

const instructions = () => screen.findByLabelText('Instructions for the whole batch')

const lots = (count: number) => screen.findAllByText(new RegExp(`${count} lots`))

test('Processing takes a lot an agent adds while it is open', async () => {
  const page = mountFollowed()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  expect((await lots(3)).length).toBeGreaterThan(0)

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(banner()).not.toBeInTheDocument()
  expect(field).toBeEnabled()
})

test('nothing is called changed while the newer batch is still being read', async () => {
  const page = mountFollowed()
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
  const page = mountFollowed()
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
  const page = mountFollowed()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')

  await page.agentAddsLot()
  expect(await screen.findByText(/Save or discard your changes/)).toBeVisible()
  expect(field).toHaveValue('Keep packets apart.')
  expect(field).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Save instructions' })).toBeEnabled()
  // The header counts the newest read's lots, whatever the draft holds.
  expect((await lots(4)).length).toBeGreaterThan(0)

  await user.click(screen.getByRole('button', { name: 'Discard changes' }))
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(banner()).not.toBeInTheDocument()
})

test('a changed batch is said under a draft even when only its review can’t be read', async () => {
  const user = userEvent.setup()
  const page = mountFollowed()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')

  vi.mocked(page.operator.read).mockRejectedValue(new Error('offline'))
  await page.agentAddsLot()
  expect(await screen.findByText(/changed since you started editing/)).toBeVisible()
  expect(screen.queryByText(/review can’t be read right now/)).toBeNull()
  expect(field).toHaveValue('Keep packets apart.')
})

test('instructions saved over a changed batch are refused, and stay typed', async () => {
  const user = userEvent.setup()
  const page = mountFollowed()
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
  const page = mountFollowed('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(drawer).toBeInTheDocument()
})

test('a newer batch waits for a save with no answer, which is sent again as it was', async () => {
  const user = userEvent.setup()
  const page = mountFollowed()
  const reply = deferred<CaptureSnapshotDto>()
  page.client.edit.mockReturnValueOnce(reply.promise)
  await user.click(await screen.findByRole('button', { name: 'Archive batch' }))

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  await act(async () => reply.reject(new Error('offline')))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()

  page.client.edit.mockReturnValueOnce(new Promise(() => {}))
  await user.click(screen.getByRole('button', { name: 'Archive batch' }))
  const [first, again] = page.client.edit.mock.calls
  expect(again).toEqual(first)
})

test('a save whose reply lands after a newer read leaves the newer batch to follow', async () => {
  const user = userEvent.setup()
  const page = mountFollowed('processing/overview', { ...splitBatch, archived: true })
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
  const page = mountFollowed()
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
  const [split] = operatorReview.retired_lots
  const splitInTwo: OperatorReviewDto = {
    ...operatorReview,
    retired_lots: [{ ...split, successor_lot_ids: [d, b] }],
  }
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

  await act(async () => review.resolve(splitInTwo))
  expect((await screen.findAllByText(/\b2 lots\b/)).length).toBeGreaterThan(0)
})

const countsAt = (revision: string): BatchAttentionDto => {
  const step = {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }
  const counts: BatchAttentionDto = {
    batch_id: batchId,
    revision,
    processing: {
      questions: 0,
      failed: 0,
      running: 0,
      lots: 3,
      paused: false,
      steps: { examine: step, research: step, images: step },
    },
    review: { to_check: 3, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 3 },
    changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
    items: [],
    items_truncated: false,
  }
  validate('BatchAttention', counts)
  return counts
}

test('the Review header reads unused files itself, and says when they or the counts can’t be read', async () => {
  const files: MediaSnapshotDto = {
    batch_id: batchId,
    revision: splitBatch.revision,
    groups: [],
    evidence: [photoEvidence(1, 'Spare photo')],
    attachments: [],
    derivations: [],
  }
  validate('MediaSnapshot', files)
  const media = { snapshot: vi.fn(async () => files) }
  const attention = { read: vi.fn(async () => countsAt(splitBatch.revision)) }
  const cache = createServerQueryClient()
  history.replaceState(null, '', `#${batchId}/review/records`)
  render(
    <Batch
      id={batchId}
      route={`${batchId}/review/records`}
      client={{ read: vi.fn(async () => splitBatch) } as unknown as Client}
      manual={manualClient()}
      onDirtyChange={vi.fn()}
    />,
    {
      cache,
      clients: { media: media as unknown as MediaClient, operator: operatorClient(), attention },
    },
  )
  const header = within(await screen.findByRole('banner'))
  expect(await header.findByRole('link', { name: 'Map, 1 unused file' })).toBeVisible()
  expect(await header.findByText('Nothing needs you')).toBeVisible()
  await waitFor(() => expect(header.queryByText('Updating…')).toBeNull())

  media.snapshot.mockRejectedValue(new Error('offline'))
  await act(() => cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'media') }))
  expect(await header.findByText('Status unavailable', {}, { timeout: 5000 })).toBeVisible()
  expect(header.queryByRole('link', { name: 'Map, 1 unused file' })).toBeNull()
  expect(header.queryByText('Nothing needs you')).toBeNull()
})

test('a split made elsewhere under a draft leaves the unused files counted, unless its history can’t be read', async () => {
  const user = userEvent.setup()
  const files: MediaSnapshotDto = {
    batch_id: batchId,
    revision: splitBatch.revision,
    groups: [],
    evidence: [
      photoEvidence(1, 'Spare photo'),
      photoEvidence(2, 'Split bag', { linked_subject_ids: [a] }),
    ],
    attachments: [],
    derivations: [],
  }
  validate('MediaSnapshot', files)
  const media = { snapshot: vi.fn(async () => files) } as unknown as MediaClient
  let counted = splitBatch.revision
  const attention = { read: async () => countsAt(counted) }
  const page = mountFollowed(`review/lots/${a}`, splitBatch, undefined, undefined, media, attention)
  const header = within(await screen.findByRole('banner'))
  const badge = { name: 'Map, 1 unused file' }
  expect(await header.findByRole('link', badge)).toBeVisible()
  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  await user.type(screen.getByLabelText('Exact pieces'), '3')

  page.splits(a)
  counted = page.saved().revision
  await page.readAgain('attention')
  await page.readAgain('capture')
  await page.readAgain('operator-review')
  expect(await screen.findByText(/changed since you started editing/)).toBeVisible()
  // The two new lots share the split one's photo, so only the spare is unused.
  await waitFor(() => expect(header.getByRole('link', badge)).toBeVisible())
  await waitFor(() => expect(header.queryByText('Updating…')).toBeNull())

  vi.mocked(page.operator.read).mockRejectedValue(new Error('offline'))
  await page.readAgain('operator-review')
  expect(await header.findByText('Status unavailable', {}, { timeout: 5000 })).toBeVisible()
  expect(header.queryByRole('link', badge)).toBeNull()
})

test('the Map takes a newer batch while a region is being edited, even once its save has no answer', async () => {
  const user = userEvent.setup()
  const files: MediaSnapshotDto = {
    batch_id: batchId,
    revision: observedBatch.revision,
    groups: [],
    evidence: [observedPhoto],
    attachments: [],
    derivations: [],
  }
  validate('MediaSnapshot', files)
  const media = { snapshot: vi.fn(async () => files) } as unknown as MediaClient
  const page = mountFollowed('review/map', observedBatch, undefined, undefined, media)
  await user.click(await screen.findByRole('button', { name: /^Show links for/ }))
  await user.click(await screen.findByRole('button', { name: /^Adjust (?!regions)/ }))
  const left = await screen.findByLabelText('Left')
  await user.clear(left)
  await user.type(left, '2')
  const lots = within(await screen.findByRole('region', { name: 'Lots' }))
  await page.agentAddsLot()
  expect((await lots.findAllByText('LED reel 1')).length).toBeGreaterThan(0)
  expect(left).toHaveValue(2)

  page.client.edit.mockRejectedValueOnce(new Error('offline'))
  await user.click(screen.getByRole('button', { name: 'Save region' }))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()
  await page.agentAddsLot()
  expect((await lots.findAllByText('LED reel 2')).length).toBeGreaterThan(0)
  expect(left).toHaveValue(2)
})

test.each([
  ['the batch', 'capture'],
  ['its lot history', 'operator-review'],
] as const)(
  'the Map and the header say so when %s can’t be read after a change',
  async (_what, failing) => {
    const files: MediaSnapshotDto = {
      batch_id: batchId,
      revision: splitBatch.revision,
      groups: [],
      // Another lot uses the split lot's photo, so the photo itself waits for nothing.
      evidence: [photoEvidence(1, 'Shared photo', { linked_subject_ids: [a, c] })],
      attachments: [],
      derivations: [],
    }
    validate('MediaSnapshot', files)
    const media = { snapshot: vi.fn(async () => files) } as unknown as MediaClient
    const page = mountFollowed('review/map', splitBatch, undefined, undefined, media)
    expect(await screen.findByRole('heading', { name: 'How photos became lots' })).toBeVisible()
    await waitFor(() => expect(screen.queryByText('Updating…')).toBeNull())
    expect(screen.queryByText('Status unavailable')).toBeNull()

    page.addLotUnread()
    const read = failing === 'capture' ? page.client.read : page.operator.read
    vi.mocked(read).mockRejectedValue(new Error('offline'))
    await page.readAgain('operator-review')
    await page.readAgain('capture')
    await waitFor(() => expect(screen.getAllByText('Status unavailable')).toHaveLength(2), {
      timeout: 5000,
    })
    expect(screen.queryByText('Updating…')).toBeNull()
  },
)

test('a read that recovers after a move to Processing leaves its drawer open', async () => {
  const user = userEvent.setup()
  const page = mountFollowed('review/records')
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
  const page = mountFollowed('capture')
  const field = await screen.findByRole('textbox', { name: /instructions/i })
  await waitFor(() => expect(field).toBeEnabled())
  const read = deferred<CaptureSnapshotDto>()
  vi.mocked(page.operator.instruct).mockImplementationOnce(async () => {
    page.client.read.mockReturnValueOnce(read.promise)
    return page.instructs('Keep packets apart.')
  })
  await user.type(field, 'Keep packets apart.')
  await user.tab()
  await waitFor(() => expect(page.client.read).toHaveBeenCalledTimes(2))

  page.show('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })
  await act(async () => read.resolve(page.saved()))
  await page.readAgain('operator-review')
  expect(drawer).toBeInTheDocument()

  page.show('processing/overview')
  expect(await instructions()).toHaveValue('Keep packets apart.')
})

test('a draft typed before the first review was read is told of a change too', async () => {
  const user = userEvent.setup()
  const first = deferred<OperatorReviewDto>()
  const page = mountFollowed('capture', splitBatch, first.promise)
  const title = await screen.findByLabelText(/title/i)
  await waitFor(() => expect(title).toBeEnabled())
  await user.type(title, ' two')

  page.addLotUnread()
  await act(async () => first.resolve(page.review()))
  await page.readAgain('capture')
  expect(await screen.findByText(/changed since you started editing/)).toBeVisible()
  expect(title).toHaveValue(`${splitBatch.title} two`)
})
