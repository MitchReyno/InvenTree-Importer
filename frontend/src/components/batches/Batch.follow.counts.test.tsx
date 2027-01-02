import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import {
  validate,
  type BatchAttentionDto,
  type MediaSnapshotDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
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
import { mountFollowed, splitBatch } from '#/test/followed-batch'
import { photoEvidence } from '#/test/media-evidence'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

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
