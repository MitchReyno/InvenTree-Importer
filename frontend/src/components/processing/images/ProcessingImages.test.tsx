import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { imageSizes } from '@invimport/contracts/media'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { render } from '#/test/render'
import { deferred } from '#/test/deferred'
import { ProcessingImages } from './ProcessingImages'
import type { MediaSnapshotDto } from '@invimport/contracts'

const saved: MediaSnapshotDto = {
  batch_id: 'batch',
  revision: '1',
  attachments: [],
  groups: [],
  derivations: [],
  evidence: [
    {
      id: 'source',
      label: 'Saved packet',
      group_id: null,
      linked_subject_ids: ['lot'],
      versions: [
        {
          id: 'version',
          evidence_id: 'source',
          kind: 'original',
          digest: 'a'.repeat(64),
          byte_size: '10',
          media_type: 'image/png',
          state: 'ready',
          decoder_build: 'fixture',
          recipe: null,
          pages: [
            { page: 1, width: 10, height: 10, preview_id: 'preview', sizes: imageSizes(10, 10) },
          ],
        },
      ],
    },
  ],
}

test('Images exposes saved output inspection and Capture link without choosing an attachment', async () => {
  const client = {
    snapshot: vi.fn(async () => saved),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(),
  }
  render(<ProcessingImages batchId="batch" client={client} />)
  expect(await screen.findByRole('heading', { name: 'Saved packet' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open exact original preview' })).toHaveAttribute(
    'href',
    '/api/v1/batches/batch/media/previews/preview',
  )
  expect(screen.getByRole('link', { name: /prepare another crop/ })).toHaveAttribute(
    'href',
    '#batch/capture',
  )
  expect(client.edit).not.toHaveBeenCalled()
  expect(client.upload).not.toHaveBeenCalled()
})

test('each file is a card that opens the viewer on the version the card shows', async () => {
  const user = userEvent.setup()
  const original = saved.evidence[0].versions[0]
  const crop = {
    ...original,
    id: 'crop',
    kind: 'derived' as const,
    pages: [
      { page: 1, width: 600, height: 800, preview_id: 'crop-preview', sizes: imageSizes(600, 800) },
    ],
  }
  const withCrop = {
    ...saved,
    evidence: [{ ...saved.evidence[0], versions: [original, crop] }],
  }
  const client = {
    snapshot: vi.fn(async () => withCrop),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(),
  }
  render(<ProcessingImages batchId="batch" client={client} />)
  const open = await screen.findByRole('button', { name: 'Open Saved packet' })
  // A portrait crop is shown whole on the 4:3 stage, never cropped to fill it.
  expect(open.querySelector('[data-photo-stage]')).toHaveAttribute('data-photo-stage', 'contain')
  expect(screen.queryByRole('region', { name: 'Retained evidence viewer' })).toBeNull()
  // A preview that fails to load leaves the file's name on the stage.
  fireEvent.error(open.querySelector('img:not([data-photo-backdrop])')!)
  expect(open.querySelector('[data-photo-stage]')).toHaveTextContent('Saved packet')

  expect(screen.getByRole('link', { name: 'Open exact original preview' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Open exact crop preview' })).toBeInTheDocument()
  await user.click(open)
  const dialog = screen.getByRole('dialog', { name: 'Saved packet' })
  expect(within(dialog).getByRole('region', { name: 'Retained evidence viewer' })).toBeVisible()
  expect(within(dialog).getByLabelText('Evidence source and version')).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
  expect(within(dialog).getByRole('img')).toHaveAttribute(
    'src',
    expect.stringContaining('crop-preview'),
  )
})

test('a gallery is called empty only from a read that is current', async () => {
  const empty = { ...saved, evidence: [] }
  const cache = createServerQueryClient()
  const again = deferred<MediaSnapshotDto>()
  const client = {
    snapshot: vi.fn(async (): Promise<MediaSnapshotDto> => empty),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(),
  }
  render(<ProcessingImages batchId="batch" client={client} />, { cache })
  const none = 'No retained images or documents yet.'
  expect(await screen.findByText(none)).toBeVisible()

  client.snapshot.mockReturnValue(again.promise)
  act(() => {
    freshReads(cache).noteHint()
    void cache.invalidateQueries()
  })
  expect(screen.queryByText(none)).toBeNull()

  await act(async () => again.resolve(empty))
  expect(await screen.findByText(none)).toBeVisible()
})

test('failed media reads report unavailable, not an empty successful gallery', async () => {
  const client = {
    snapshot: vi.fn().mockRejectedValue(new Error('offline')),
    upload: vi.fn(),
    removalImpact: vi.fn(),
    edit: vi.fn(),
  }
  render(<ProcessingImages batchId="batch" client={client} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Current media status is unavailable')
  expect(screen.queryByText('No retained images or documents yet.')).not.toBeInTheDocument()
})

test('a help button beside the outputs heading says preparing a crop does not approve it', async () => {
  const user = userEvent.setup()
  const client = {
    snapshot: vi.fn(async () => saved),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(),
  }
  render(<ProcessingImages batchId="batch" client={client} />)
  const heading = screen.getByRole('heading', { name: 'Originals and documentary crops' })

  await user.click(
    within(heading.parentElement!).getByRole('button', { name: 'About image outputs' }),
  )
  expect(await screen.findByRole('dialog', { name: 'About image outputs' })).toHaveTextContent(
    'Preparing a crop does not approve it for inventory.',
  )
})

test('a first visit shows the gallery’s skeleton, not a loading line, until the read lands', async () => {
  const read = deferred<MediaSnapshotDto>()
  const client = {
    snapshot: vi.fn(() => read.promise),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(),
  }
  render(<ProcessingImages batchId="batch" client={client} />)

  expect(screen.queryByText(/Loading retained image outputs/)).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
  await act(async () => {
    read.resolve(saved)
    await read.promise
  })
  expect(await screen.findByRole('heading', { name: 'Saved packet' })).toBeVisible()
})
