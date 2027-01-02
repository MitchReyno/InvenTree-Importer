import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { validate, type MediaSnapshotDto, type OperatorReviewDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { MediaClient } from '#/media/types'
import { deferred } from '#/test/deferred'
import { batchId, installOperatorReviewTest } from '#/test/operator-review'
import {
  banner,
  instructions,
  lots,
  mountFollowed,
  observedBatch,
  observedPhoto,
  splitBatch,
} from '#/test/followed-batch'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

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
