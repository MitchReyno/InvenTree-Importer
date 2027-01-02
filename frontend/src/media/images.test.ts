import { describe, expect, it } from 'vitest'
import { imageSizes } from '@invimport/contracts/media'
import { photoEvidence, photoVersion } from '#/test/media-evidence'
import {
  containSizes,
  coverSizes,
  needsFullResolution,
  observationImage,
  photoViewImage,
  pictureKey,
  previewImage,
  renderedView,
  retriedImage,
  shownVersion,
} from './images'

const page = (width: number, height: number) => ({
  preview_id: 'p',
  width,
  height,
  sizes: imageSizes(width, height),
})

const base = '/api/v1/batches/b/media/previews/p'

const widths = (srcSet?: string) =>
  srcSet?.split(', ').map((candidate) => candidate.split(' ')) ?? []

describe('previewImage', () => {
  it('offers a large photo only the sizes its usage allows, never the full page', () => {
    const card = previewImage('b', page(4032, 3024), 'card')
    expect(widths(card.srcSet)).toEqual([
      [`${base}?size=thumb`, '320w'],
      [`${base}?size=card`, '960w'],
    ])
    expect(card.src).toBe(`${base}?size=card`)
    expect([card.width, card.height]).toEqual([4032, 3024])
    const viewer = previewImage('b', page(4032, 3024), 'viewer')
    expect(widths(viewer.srcSet).map(([, width]) => width)).toEqual(['320w', '960w', '2048w'])
    expect(viewer.srcSet).not.toContain(`${base} `)
  })

  it('adds the full page when the source is too small to have the largest size', () => {
    const card = previewImage('b', page(800, 600), 'card')
    expect(widths(card.srcSet)).toEqual([
      [`${base}?size=thumb`, '320w'],
      [base, '800w'],
    ])
    expect(card.src).toBe(base)
    expect(previewImage('b', page(300, 200), 'card').srcSet).toBe(`${base} 300w`)
  })

  it('offers every listed size, the full page included, for zooming', () => {
    const zoom = previewImage('b', page(4032, 3024), 'zoom')
    expect(widths(zoom.srcSet).map(([, width]) => width)).toEqual([
      '320w',
      '960w',
      '2048w',
      '4032w',
    ])
    expect(zoom.src).toBe(base)
  })

  it('offers only the sizes the API lists', () => {
    const listed = { ...page(4032, 3024), sizes: imageSizes(4032, 3024).slice(1) }
    expect(widths(previewImage('b', listed, 'card').srcSet)).toEqual([
      [`${base}?size=card`, '960w'],
    ])
  })
})

describe('observationImage', () => {
  const observation = (width: number, height: number) => ({
    id: 'o',
    evidence_version_id: 'v',
    page: 1,
    region: { kind: 'pixels' as const, x: 5, y: 6, width, height },
  })

  const crop = '/api/v1/batches/b/media/observations/o/crop'

  it('sizes from the region, under its revision', () => {
    const landscape = observationImage('b', observation(1800, 1200), 'card')
    expect(widths(landscape.srcSet)).toEqual([
      [`${crop}?size=thumb&rev=v-1-5-6-1800-1200`, '320w'],
      [`${crop}?size=card&rev=v-1-5-6-1800-1200`, '960w'],
    ])
    expect([landscape.width, landscape.height]).toEqual([1800, 1200])
    // A portrait region scales its long edge, so its thumb is 128 pixels wide.
    expect(widths(observationImage('b', observation(1200, 3000), 'card').srcSet)[0][1]).toBe('128w')
    expect(observationImage('b', observation(200, 150), 'thumbnail').srcSet).toBe(
      `${crop}?rev=v-1-5-6-200-150 200w`,
    )
  })

  it('lets a narrow region in a cover thumbnail reach the view size at high density', () => {
    const region = observation(3600, 400)
    const image = observationImage(
      'b',
      region,
      'thumbnail',
      coverSizes({ width: 64, height: 64 }, region.region),
    )
    // 64 px × 9 wide = 576 CSS px, 1728 pixels at 3×, so the 2048 px view crop qualifies.
    expect(image.sizes).toBe('576px')
    expect(widths(image.srcSet).map(([, width]) => width)).toEqual(['320w', '960w', '2048w'])
  })
})

describe('photoViewImage', () => {
  it('offers the recut photo at the sizes its entry lists', () => {
    const image = photoViewImage(
      { batchId: 'b', jobId: 'j' },
      { width: 576, height: 768 },
      { attempt_id: 'a', seq: '4', sizes: imageSizes(576, 768) },
      'card',
      '120px',
    )
    const [thumb, full] = widths(image.srcSet)
    expect(thumb).toEqual([expect.stringMatching(/\?size=thumb$/), '240w'])
    expect(full).toEqual([expect.not.stringContaining('size='), '576w'])
    expect(image).toMatchObject({ sizes: '120px', width: 576, height: 768 })
  })
})

describe('renderedView', () => {
  const shape = { width: 500, height: 280 }

  const url = (size: string) => `/figure?size=${size}`

  it('offers the thumbnail and the view, or the view alone when they are as wide', () => {
    const thumb = { size: 'thumb' as const, width: 480, height: 269 }
    const view = { size: 'view' as const, width: 1000, height: 560 }
    expect(renderedView([thumb, view], shape, url, '56px')).toEqual({
      src: '/figure?size=view',
      srcSet: '/figure?size=thumb 480w, /figure?size=view 1000w',
      sizes: '56px',
      width: 1000,
      height: 560,
    })
    expect(renderedView([thumb, { ...view, width: 480 }], shape, url, '56px').srcSet).toBe(
      '/figure?size=view 480w',
    )
  })

  it('asks for the view when no size is listed', () => {
    expect(renderedView([], shape, url, '56px')).toEqual({ src: '/figure?size=view', ...shape })
  })
})

describe('retriedImage', () => {
  it('asks again for every candidate, and changes nothing before a failure', () => {
    const image = { src: '/a?size=view', srcSet: '/a?size=thumb 4w, /a 8w', width: 8, height: 6 }
    expect(retriedImage(image, 0)).toBe(image)
    expect(retriedImage(image, 2)).toEqual({
      ...image,
      src: '/a?size=view&retry=2',
      srcSet: '/a?size=thumb&retry=2 4w, /a?retry=2 8w',
    })
  })
})

describe('pictureKey', () => {
  it('is the same at every size and retry, and differs by revision and picture', () => {
    expect(pictureKey('/a?size=thumb')).toBe(pictureKey('/a'))
    expect(pictureKey('/a?size=thumb&rev=1')).toBe(pictureKey('/a?rev=1'))
    expect(pictureKey('http://app.test/a?size=view')).toBe(pictureKey('/a'))
    expect(pictureKey('/a?size=view&retry=1')).toBe(pictureKey('/a'))
    const keys = ['/a', '/b', '/a?rev=1', '/a?rev=2'].map(pictureKey)
    expect(new Set(keys).size).toBe(4)
  })
})

describe('containSizes', () => {
  it('is the whole-pixel width of the image fitted in its box', () => {
    const box = { width: 240, height: 160 }
    expect(containSizes(box, { width: 1024, height: 768 })).toBe('213px')
    expect(containSizes(box, { width: 2000, height: 500 })).toBe('240px')
  })
})

describe('narrow sources', () => {
  it('never repeats a width descriptor, keeping the most detailed candidate', () => {
    const image = observationImage(
      'b',
      {
        id: 'o',
        evidence_version_id: 'v',
        page: 1,
        region: { kind: 'pixels', x: 0, y: 0, width: 1, height: 1800 },
      },
      'thumbnail',
    )
    expect(image.srcSet).toBe('/api/v1/batches/b/media/observations/o/crop?rev=v-1-0-0-1-1800 1w')
  })
})

describe('needsFullResolution', () => {
  it('promotes once zoom × width × density exceeds the view width, and never below it', () => {
    const large = page(4032, 3024)
    expect(needsFullResolution(large, 1024, 2, 1)).toBe(false)
    expect(needsFullResolution(large, 1025, 2, 1)).toBe(true)
    expect(needsFullResolution(large, 900, 1, 3)).toBe(true)
    expect(needsFullResolution(large, 900, 1, 2)).toBe(false)
    expect(needsFullResolution(page(900, 1200), 900, 3, 3)).toBe(false)
  })
})

describe('shownVersion', () => {
  const original = photoVersion(0x102, 2, { media_type: 'application/pdf' })

  it('shows a ready crop in place of its original', () => {
    const crop = photoVersion(0x103, 2, { kind: 'derived' })
    const queued = photoVersion(0x104, 2, { kind: 'derived', state: 'queued', pages: [] })
    const evidence = photoEvidence(2, 'a.jpg', { versions: [photoVersion(0x102, 2), crop, queued] })

    expect(shownVersion(evidence)?.id).toBe(crop.id)
  })

  it('never shows cut pages in place of the document, even one too long to preview', () => {
    const extract = photoVersion(0x103, 2, {
      kind: 'derived',
      media_type: 'application/pdf',
      recipe: {
        version: 'pdf-page-extract/1',
        source_version_id: original.id,
        source_digest: original.digest,
        first_page: 3,
        last_page: 5,
      },
    })
    const long = { ...original, state: 'limit_exceeded' as const, pages: [] }

    for (const whole of [original, long]) {
      const evidence = photoEvidence(2, 'book.pdf', { versions: [whole, extract] })
      expect(shownVersion(evidence)?.id).toBe(whole.id)
    }
  })
})
