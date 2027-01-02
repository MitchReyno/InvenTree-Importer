import { cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import type { MediaEvidenceDto, MediaVersionDto } from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'
import { EventTime } from '#/components/ui'
import { mediaResource } from '#/media/types'
import { setDebugMode } from '#/test/debug-mode'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import { render } from '#/test/render'
import { MediaEvidenceCard } from './MediaEvidenceCard'

const BATCH = mediaId(1)
const original = photoVersion(0x102, 2)
const crop = photoVersion(0x103, 2, { kind: 'derived' })

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function show(
  versions: MediaVersionDto[],
  linked?: string,
  disabled = false,
  extract?: Parameters<typeof MediaEvidenceCard>[0]['extract'],
  fetched?: MediaEvidenceDto['fetched_from'],
) {
  const onCrop = vi.fn()
  const evidence = photoEvidence(2, 'a.jpg', {
    versions,
    ...(fetched ? { fetched_from: fetched } : {}),
  })

  const labels = (word: string) => ({
    evidence: new Map([[evidence.id, `${word} file`]]),
    versions: new Map(versions.map((version) => [version.id, `${word} ${version.kind}`])),
  })

  render(
    <MediaEvidenceCard
      batchId={BATCH}
      evidence={evidence}
      labels={labels('Exact')}
      names={labels('Shown')}
      linkedVersionId={linked}
      disabled={disabled}
      onCrop={onCrop}
      extract={extract}
    />,
  )

  return onCrop
}

const version = (name: string) => within(screen.getByRole('group', { name }))

test('each version can be downloaded, and only the original is cropped', async () => {
  const onCrop = show([original, crop])
  expect(screen.getByRole('heading', { name: 'Exact file' })).toBeVisible()
  expect(version('Shown original').getByText('Exact original · ready')).toBeVisible()
  for (const [name, { id, kind }] of [
    ['Shown original', original],
    ['Shown derived', crop],
  ] as const) {
    expect(version(name).getByRole('link', { name: `Download retained ${kind}` })).toHaveAttribute(
      'href',
      mediaResource(BATCH, 'versions', id),
    )
  }
  expect(version('Shown derived').queryByRole('button', { name: /Prepare crop/ })).toBeNull()

  await userEvent.click(
    version('Shown original').getByRole('button', { name: 'Prepare crop / rotation' }),
  )
  expect(onCrop.mock.calls).toEqual([[original, 1]])
})

test('each page of a document is cropped on its own', async () => {
  const [page] = original.pages
  const document = photoVersion(0x104, 2, {
    media_type: 'application/pdf',
    pages: [
      page,
      {
        ...page,
        page: 2,
        width: 600,
        height: 800,
        preview_id: mediaId(99),
        sizes: imageSizes(600, 800),
      },
    ],
  })
  const onCrop = show([document])
  expect(screen.getByText('600 × 800 source pixels · page 2')).toBeVisible()
  await userEvent.click(screen.getAllByRole('button', { name: 'Prepare crop / rotation' })[1])
  expect(onCrop.mock.calls).toEqual([[document, 2]])
})

test('the version a link opened is marked and brought into view, and only it', () => {
  // jsdom has no scrolling, so the element asked to scroll is recorded.
  const scrolled: Element[] = []
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
  }
  show([original, crop], crop.id)
  const marked = screen.getByRole('group', { name: 'Shown derived' })
  expect(marked).toHaveAttribute('aria-current', 'true')
  expect(scrolled).toEqual([marked])
  expect(within(marked).getByText('Linked version: Shown derived')).toBeVisible()
  expect(screen.getByRole('group', { name: 'Shown original' })).not.toHaveAttribute('aria-current')
})

test('cut pages are numbered as in the document they were cut from', () => {
  const [page] = original.pages
  const recipe = {
    version: 'pdf-page-extract/1' as const,
    source_version_id: original.id,
    source_digest: original.digest,
    first_page: 140,
    last_page: 141,
  }
  const pages = [page, { ...page, page: 2, preview_id: mediaId(99) }]
  show([photoVersion(0x104, 2, { kind: 'derived', media_type: 'application/pdf', recipe, pages })])
  expect(screen.getAllByText(/source pixels/).map((node) => node.textContent)).toEqual([
    '4000 × 3000 source pixels · page 140',
    '4000 × 3000 source pixels · page 141',
  ])
  expect(screen.getByRole('img', { name: 'a.jpg, derived, page 141' })).toBeVisible()
})

test('a fetched file says from where and when, and links only an address a browser may open', () => {
  const at = '2025-11-20T21:09:00.000Z'
  const { container } = render(<EventTime at={at} />)
  const url = 'https://www.example.com/ne555.pdf'
  show([original], undefined, false, undefined, { url, fetched_at: at })
  expect(screen.getByRole('link', { name: url })).toHaveAttribute('href', url)
  expect(screen.getByText(/^Fetched from/)).toHaveTextContent(
    `Fetched from ${url} · ${container.textContent}`,
  )
  cleanup()
  show([original])
  expect(screen.queryByText(/^Fetched from/)).toBeNull()
})

test('nothing can be cropped while media can’t be edited', () => {
  show([original], undefined, true)
  expect(screen.getByRole('button', { name: 'Prepare crop / rotation' })).toBeDisabled()
})

test('a file that couldn’t be read shows its state in words, with nothing to crop', () => {
  show([photoVersion(0x102, 2, { state: 'limit_exceeded', pages: [] })])
  expect(screen.getByText('Exact original · limit exceeded')).toBeVisible()
  expect(screen.queryByRole('button', { name: /Prepare crop/ })).toBeNull()
})

test('debug mode shows the kept bytes, and the decoder once one has read them', () => {
  setDebugMode(true)
  onTestFinished(() => setDebugMode(false))
  show([photoVersion(0x105, 2, { decoder_build: 'decoder/7' }), crop])
  expect(version('Shown original').getByText('decoder/7')).toBeInTheDocument()
  expect(version('Shown derived').getByText('SHA-256')).toBeInTheDocument()
  expect(version('Shown derived').queryByText('Decoder build')).toBeNull()
})

test('a PDF too large for InvenTree says so, and never that it can be attached whole', () => {
  const pdf = { media_type: 'application/pdf', byte_size: String(12 * 1024 * 1024) } as const
  const long = photoVersion(0x102, 2, { ...pdf, state: 'limit_exceeded', pages: [] })
  show([long])
  expect(
    version('Shown original').getByText('Exact original · too long or too large to preview'),
  ).toBeVisible()
  expect(version('Shown original').getByText(/^The whole file/)).toHaveTextContent(
    'The whole file is over 10 MiB, the most InvenTree takes. Cut out the pages you need below.',
  )
  expect(screen.queryByText(/attached whole/)).toBeNull()
})

test('pages are cut from a PDF original, even one too long to preview, and progress is said there', async () => {
  const long = photoVersion(0x102, 2, {
    media_type: 'application/pdf',
    state: 'limit_exceeded',
    pages: [],
  })
  const onExtract = vi.fn(async () => true)
  const derivation = {
    id: mediaId(9),
    evidence_id: mediaId(2),
    recipe: {
      version: 'pdf-page-extract/1' as const,
      source_version_id: long.id,
      source_digest: long.digest,
      first_page: 3,
      last_page: 5,
    },
    state: 'queued' as const,
    version_id: null,
  }
  show([long, crop], undefined, false, {
    derivations: [derivation],
    disabled: false,
    onExtract,
    onDirtyChange: vi.fn(),
  })
  const document = version('Shown original')
  expect(document.getByText('Exact original · too long or too large to preview')).toBeVisible()
  expect(document.getByText(/^It can still be attached whole/)).toBeVisible()
  expect(document.getByRole('status')).toHaveTextContent('Cutting pages 3–5…')
  expect(version('Shown derived').queryByRole('form')).toBeNull()

  await userEvent.type(document.getByRole('textbox', { name: 'First page' }), '7')
  await userEvent.click(document.getByRole('button', { name: 'Cut pages' }))
  expect(onExtract.mock.calls).toEqual([[long, { first_page: 7, last_page: 7 }]])
})

test('each page opens larger', async () => {
  show([original])
  await userEvent.click(screen.getByRole('button', { name: 'Enlarge: a.jpg, original, page 1' }))
  expect(screen.getByRole('dialog', { name: 'a.jpg, original, page 1' })).toBeVisible()
})
