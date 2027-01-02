import { render, screen } from '@testing-library/react'
import type { MediaEvidenceDto, MediaVersionDto } from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import { imageSizes } from '@invimport/contracts/media'
import { EvidenceFileTile, fileTileShape } from './EvidenceFileTile'

const batchId = '10000000-0000-4000-8000-000000000001'

function version(id: string, overrides: Partial<MediaVersionDto>): MediaVersionDto {
  return {
    id,
    evidence_id: 'e',
    kind: 'original',
    digest: 'a'.repeat(64),
    byte_size: '10',
    media_type: 'image/jpeg',
    state: 'ready',
    decoder_build: 'fixture/1',
    recipe: null,
    pages: [
      { page: 1, width: 10, height: 10, preview_id: `preview-${id}`, sizes: imageSizes(10, 10) },
    ],
    ...overrides,
  } as MediaVersionDto
}

function evidenceOf(versions: MediaVersionDto[]): MediaEvidenceDto {
  return { id: 'e', label: 'Packet', group_id: null, linked_subject_ids: [], versions }
}

function tile(versions: MediaVersionDto[]) {
  const evidence = evidenceOf(versions)
  return render(
    <EvidenceFileTile
      batchId={batchId}
      evidence={evidence}
      name="Packet"
      support="2 lots"
      selectable
      selected={false}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
    />,
  )
}

describe('EvidenceFileTile', () => {
  it('shows a ready crop in place of its original', () => {
    tile([version('o', {}), version('d', { kind: 'derived' })])

    expect(
      screen.getByRole('button', { name: 'Open Packet' }).querySelector('img'),
    ).toHaveAttribute('src', expect.stringContaining('preview-d'))
    expect(screen.getByText('2 lots')).toBeInTheDocument()
  })

  it('loads a card-sized preview of a large photo, with its intrinsic size', () => {
    tile([
      version('o', {
        pages: [
          {
            page: 1,
            width: 4032,
            height: 3024,
            preview_id: 'preview-o',
            sizes: imageSizes(4032, 3024),
          },
        ],
      }),
    ])
    const image = screen.getByRole('button', { name: 'Open Packet' }).querySelector('img')!
    expect(image.getAttribute('srcset')).toContain('preview-o?size=card 960w')
    expect(image.getAttribute('srcset')).not.toContain('preview-o 4032w')
    expect([image.getAttribute('width'), image.getAttribute('height')]).toEqual(['4032', '3024'])
    expect(image).toHaveAttribute('loading', 'lazy')
  })

  it('says a preview is being prepared or could not be made, without decoder detail', () => {
    const { unmount } = tile([version('o', { state: 'queued', pages: [] })])
    expect(screen.getByText('Preparing…')).toBeInTheDocument()
    unmount()

    tile([version('o', { state: 'malformed', pages: [] })])
    expect(screen.getByText('The preview couldn’t be made.')).toBeInTheDocument()
    expect(screen.queryByText(/malformed/)).not.toBeInTheDocument()
  })

  it('says a usable PDF is only too long to preview', () => {
    tile([version('o', { state: 'limit_exceeded', media_type: 'application/pdf', pages: [] })])
    expect(screen.getByText('This file is too long or too large to preview.')).toBeInTheDocument()
    expect(screen.queryByText(/couldn’t be made/)).not.toBeInTheDocument()
  })

  it('tags PDFs as documents', () => {
    tile([version('o', { media_type: 'application/pdf' })])

    expect(screen.getByText('Document · 2 lots')).toBeInTheDocument()
  })

  it('frames a tall page at the tile limit and says so in the caption', () => {
    const pdf = version('o', {
      media_type: 'application/pdf',
      pages: [
        {
          page: 1,
          width: 1240,
          height: 3200,
          preview_id: 'preview-o',
          sizes: imageSizes(1240, 3200),
        },
      ],
    })
    tile([pdf])

    expect(fileTileShape(evidenceOf([pdf]))).toEqual({
      ratio: 0.75,
      clamped: 'tall',
    })
    expect(screen.getByText('Document · Tall · 2 lots')).toBeInTheDocument()
    const image = screen.getByRole('button', { name: 'Open Packet' }).querySelector('img')!
    expect(image).toHaveAttribute('sizes', '(max-width: 759.98px) 169px, 180px')
    expect(image).toHaveStyle({ objectPosition: 'top' })
  })

  it('frames a wide strip at the tile limit, centred, and says so in the caption', () => {
    const strip = version('o', {
      pages: [
        {
          page: 1,
          width: 4000,
          height: 600,
          preview_id: 'preview-o',
          sizes: imageSizes(4000, 600),
        },
      ],
    })
    tile([strip])

    expect(fileTileShape(evidenceOf([strip]))).toEqual({ ratio: 2.4, clamped: 'wide' })
    expect(screen.getByText('Wide · 2 lots')).toBeInTheDocument()
    const image = screen.getByRole('button', { name: 'Open Packet' }).querySelector('img')!
    expect(image).toHaveStyle({ objectPosition: 'center' })
  })

  it('sizes a landscape photo by its tile width and keeps 4:3 without a page', () => {
    const photo = version('o', {
      pages: [
        {
          page: 1,
          width: 4032,
          height: 3024,
          preview_id: 'preview-o',
          sizes: imageSizes(4032, 3024),
        },
      ],
    })
    tile([photo])

    expect(fileTileShape(evidenceOf([photo]))).toEqual({
      ratio: 4032 / 3024,
      clamped: null,
    })
    const image = screen.getByRole('button', { name: 'Open Packet' }).querySelector('img')!
    expect(image).toHaveAttribute('sizes', '(max-width: 759.98px) 300px, 320px')
    expect(
      fileTileShape(evidenceOf([version('q', { state: 'queued', pages: [] })])).ratio,
    ).toBeCloseTo(4 / 3)
  })
})
