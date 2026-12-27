import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import type { MediaEvidenceDto } from '@invimport/contracts'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import { render } from '#/test/render'
import { ProcessingImageCard } from './ProcessingImageCard'

const BATCH = mediaId(1)

function show(source: MediaEvidenceDto, named?: string) {
  render(
    <ProcessingImageCard
      batchId={BATCH}
      source={source}
      labels={
        named === undefined
          ? undefined
          : { evidence: new Map([[source.id, named]]), versions: new Map() }
      }
      unavailable={false}
    />,
  )
}

const versions = (name: string) => screen.getByLabelText(`Versions of ${name}`)

test('a photo opens in the viewer, and closes again', async () => {
  show(photoEvidence(2, 'a.jpg', { linked_subject_ids: [mediaId(9)] }))
  expect(screen.getByText('1 retained version · 1 linked subject')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  const open = screen.getByRole('button', { name: 'Open a.jpg' })
  expect(open.querySelector('img')).toHaveAttribute('src', expect.stringContaining(BATCH))
  await userEvent.click(open)
  const viewer = screen.getByRole('dialog', { name: 'a.jpg' })
  await userEvent.click(within(viewer).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('each version says what it is, and links its preview once it has one', () => {
  const original = photoVersion(0x102, 2)
  const crop = photoVersion(0x103, 2, { kind: 'derived', state: 'queued', pages: [] })
  show(photoEvidence(2, 'a.jpg', { versions: [original, crop] }))
  expect(screen.getByText('2 retained versions · 0 linked subjects')).toBeVisible()
  const [first, second] = [...versions('a.jpg').children] as HTMLElement[]
  expect(first).toHaveTextContent('Original')
  expect(first).toHaveTextContent('ready · 1 page')
  expect(within(first).getByRole('link', { name: 'Open exact original preview' })).toHaveAttribute(
    'href',
    expect.stringContaining(original.pages[0].preview_id),
  )
  expect(second).toHaveTextContent('Documentary crop')
  expect(second).toHaveTextContent('queued · 0 pages')
  expect(within(second).queryByRole('link')).toBeNull()
})

test('pages cut from a document are named by their numbers', () => {
  const pages = photoVersion(0x103, 2, {
    kind: 'derived',
    media_type: 'application/pdf',
    recipe: {
      version: 'pdf-page-extract/1',
      source_version_id: mediaId(0x102),
      source_digest: 'a'.repeat(64),
      first_page: 3,
      last_page: 5,
    },
  })
  show(photoEvidence(2, 'a.pdf', { versions: [pages] }))
  expect(versions('a.pdf')).toHaveTextContent('Pages 3–5')
  expect(versions('a.pdf')).not.toHaveTextContent('crop')
  expect(screen.getByRole('link', { name: 'Open exact pages 3–5 preview' })).toBeVisible()
})

test('a long PDF is called too long to preview, never failed, and counts no pages', () => {
  const long = photoVersion(0x102, 2, {
    media_type: 'application/pdf',
    state: 'limit_exceeded',
    pages: [],
  })
  show(photoEvidence(2, 'a.pdf', { versions: [long] }))
  const state = 'too long or too large to preview'
  expect(screen.getByRole('button', { name: `Open a.pdf · ${state}` })).toHaveTextContent(state)
  expect(versions('a.pdf')).toHaveTextContent(new RegExp(`^Original${state}$`))
})

test.each([
  ['still being prepared', [photoVersion(0x102, 2, { state: 'queued', pages: [] })], 'queued'],
  ['with no versions', [], 'No versions'],
])('a file %s says so in place of its picture', (_case, kept, state) => {
  show(photoEvidence(2, 'a.jpg', { versions: kept }))
  expect(screen.getByRole('button', { name: `Open a.jpg · ${state}` })).toHaveTextContent(state)
})

test('a file sharing its name is told apart by its number', () => {
  show(photoEvidence(2, 'a.jpg'), 'a.jpg (2)')
  expect(screen.getByRole('heading', { name: 'a.jpg (2)' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Open a.jpg (2)' })).toBeVisible()
})

test('a crop’s own preview is linked as the crop', () => {
  const crop = photoVersion(0x103, 2, { kind: 'derived' })
  show(photoEvidence(2, 'a.jpg', { versions: [photoVersion(0x102, 2), crop] }))
  expect(screen.getByRole('link', { name: 'Open exact crop preview' })).toHaveAttribute(
    'href',
    expect.stringContaining(crop.pages[0].preview_id),
  )
})
