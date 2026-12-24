import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import {
  validate,
  type MediaSnapshotDto,
  type ProcessingImagesReviewDto,
} from '@invimport/contracts'
import type { MediaClient } from '#/media/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { imageCrop, imagesProposal } from '#/test/images-proposal'
import { mediaId } from '#/test/media-evidence'
import { fixtureScope, render } from '#/test/render'
import { ImagesReview } from './ImagesReview'

type Props = Parameters<typeof ImagesReview>[0]

const proposal = imagesProposal([imageCrop(1, { role: 'part_image' })])

function show(
  proposals: ProcessingImagesReviewDto['proposals'] | null,
  props: Partial<Props> = {},
) {
  const review: ProcessingImagesReviewDto = {
    media_revision: '1',
    proposals: proposals ?? [],
    selections: [],
  }
  validate('ProcessingImagesReview', review)
  const images = vi.fn(async () => {
    if (!proposals) {
      throw new Error('down')
    }

    return review
  })
  render(<ImagesReview batchId={mediaId(1)} processing={{ images }} {...props} />)

  return images
}

const lots = () => screen.getAllByRole('heading', { level: 3 }).map((title) => title.textContent)

test('each lot shows its newest proposal, by its label', async () => {
  const older = { ...proposal, proposal_id: mediaId(30), summary: 'An earlier try.' }
  const images = show([proposal, older], { lotLabel: () => 'Packet A' })
  expect(await screen.findByText('Two crops of the part.')).toBeVisible()
  expect(images).toHaveBeenCalledExactlyOnceWith(mediaId(1))
  expect(screen.queryByText('An earlier try.')).toBeNull()
  expect(lots().join()).toContain('Packet A')
})

test('a lot this page has no label for goes by the start of its id', async () => {
  show([proposal], { lotLabel: () => undefined })
  await screen.findByText('Two crops of the part.')
  expect(lots().join()).toContain(`Lot ${proposal.lot_id.slice(0, 8)}`)
})

test('with no proposal yet it says so', async () => {
  show([])
  expect(await screen.findByText('Images hasn’t proposed any crops yet.')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a failed read isn’t taken for no proposals', async () => {
  show(null)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Proposed crops are unavailable right now.',
  )
  expect(screen.queryByText(/hasn’t proposed any crops/)).toBeNull()
})

test.each([
  ['an older receipt, replayed, leaves the newer read', '8', '9'],
  ['a newer receipt is shown at once', '10', '10'],
])('%s', async (_case, receipt, kept) => {
  const media = (revision: string) =>
    ({ batch_id: mediaId(1), revision }) as unknown as MediaSnapshotDto

  const cache = createServerQueryClient()
  const key = serverQueryKey(fixtureScope, 'media', mediaId(1))
  cache.setQueryData(key, media('9'))
  const edit = vi.fn(async () => media(receipt))
  const review = { media_revision: '7', proposals: [proposal], selections: [] }
  render(
    <ImagesReview
      batchId={mediaId(1)}
      processing={{ images: async () => review }}
      media={{ client: { edit } as unknown as MediaClient }}
    />,
    { cache },
  )
  await screen.findByRole('button', { name: 'Confirm images' })
  for (const picture of document.querySelectorAll('img')) {
    fireEvent.load(picture)
  }
  await waitFor(() => {
    const confirm = screen.getByRole('button', { name: 'Confirm images' })
    expect(confirm).not.toHaveAttribute('aria-disabled', 'true')
  })
  await userEvent.click(screen.getByRole('button', { name: 'Confirm images' }))
  expect(await screen.findByText(/^Confirmed\./)).toBeVisible()
  expect(edit).toHaveBeenCalledOnce()
  expect(cache.getQueryData<MediaSnapshotDto>(key)?.revision).toBe(kept)
})
