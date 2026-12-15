import { describe, expect, it } from 'vitest'

import {
  CAPTURE_MIN_RATIO,
  chipFrame,
  clampRatio,
  fitBox,
  pageShape,
  stripTile,
  tileFit,
  viewerFit,
} from './photo-frame'

describe('pageShape', () => {
  it.each([
    [1240, 3200, 'document'],
    [599, 1000, 'document'],
    [600, 1000, 'portrait'],
    [3024, 4032, 'portrait'],
    [899, 1000, 'portrait'],
    [900, 1000, 'landscape'],
    [4032, 3024, 'landscape'],
    [2000, 1000, 'landscape'],
    [2001, 1000, 'strip'],
  ] as const)('classes %i × %i as %s', (width, height, shape) => {
    expect(pageShape({ width, height })).toBe(shape)
  })
})

describe('clampRatio', () => {
  it('keeps ratios inside the limits and clamps the rest', () => {
    expect(clampRatio(0.75)).toBe(0.75)
    expect(clampRatio(0.3875)).toBe(0.6)
    expect(clampRatio(5)).toBe(2.4)
  })
})

describe('stripTile', () => {
  it('fits an ordinary page and labels clamped extremes', () => {
    expect(stripTile({ width: 3024, height: 4032 })).toEqual({ ratio: 0.75, clamped: null })
    expect(stripTile({ width: 1240, height: 3200 })).toEqual({ ratio: 0.6, clamped: 'tall' })
    expect(stripTile({ width: 3000, height: 600 })).toEqual({ ratio: 2.4, clamped: 'wide' })
  })

  it('clamps Capture tiles at its own minimum', () => {
    expect(stripTile({ width: 1240, height: 3200 }, CAPTURE_MIN_RATIO)).toEqual({
      ratio: 0.75,
      clamped: 'tall',
    })
    expect(stripTile({ width: 3024, height: 4032 }, CAPTURE_MIN_RATIO).clamped).toBeNull()
  })

  it('falls back to 4:3 without a page', () => {
    expect(stripTile(undefined)).toEqual({ ratio: 4 / 3, clamped: null })
  })
})

describe('tileFit', () => {
  const square = { width: 48, height: 48 }

  it('fills a square tile with a roughly square region', () => {
    expect(tileFit({ width: 400, height: 360 }, square)).toBe('cover')
  })

  it('fits a region at exactly twice the tile ratio but not beyond', () => {
    expect(tileFit({ width: 200, height: 100 }, square)).toBe('cover')
    expect(tileFit({ width: 100, height: 200 }, square)).toBe('cover')
    expect(tileFit({ width: 201, height: 100 }, square)).toBe('contain')
    expect(tileFit({ width: 300, height: 2100 }, square)).toBe('contain')
  })

  it('measures against the tile’s own shape', () => {
    expect(tileFit({ width: 2000, height: 900 }, { width: 44, height: 34 })).toBe('cover')
    expect(tileFit({ width: 2400, height: 900 }, { width: 44, height: 34 })).toBe('contain')
  })
})

describe('chipFrame', () => {
  it('takes width from the region within limits', () => {
    expect(chipFrame({ width: 1500, height: 1000 }, 64)).toEqual({
      width: 96,
      height: 64,
      fit: 'cover',
    })
  })

  it('caps a wide region and fits it whole', () => {
    expect(chipFrame({ width: 2720, height: 300 }, 64)).toEqual({
      width: 192,
      height: 64,
      fit: 'contain',
    })
  })

  it('floors a thin region and fits it whole', () => {
    expect(chipFrame({ width: 300, height: 2100 }, 64)).toEqual({
      width: 48,
      height: 64,
      fit: 'contain',
    })
  })
})

describe('fitBox', () => {
  it('fits a portrait image by height and a landscape one by width', () => {
    expect(fitBox({ width: 640, height: 460 }, { width: 3024, height: 4032 })).toEqual({
      width: 345,
      height: 460,
    })
    expect(fitBox({ width: 640, height: 460 }, { width: 4032, height: 3024 })).toEqual({
      width: 613,
      height: 460,
    })
    expect(fitBox({ width: 400, height: 460 }, { width: 4032, height: 3024 })).toEqual({
      width: 400,
      height: 300,
    })
  })
})

describe('viewerFit', () => {
  const stage = { width: 640, height: 460 }

  it('shows a portrait or landscape page whole', () => {
    expect(viewerFit(stage, { width: 3024, height: 4032 })).toEqual({
      width: 345,
      height: 460,
      stageHeight: 460,
      scrolls: false,
    })
  })

  it('fits a document to the stage width and scrolls', () => {
    expect(viewerFit(stage, { width: 1240, height: 3200 })).toEqual({
      width: 640,
      height: 1652,
      stageHeight: 460,
      scrolls: true,
    })
  })

  it('shortens the stage to a strip, but not below its minimum', () => {
    expect(viewerFit(stage, { width: 3000, height: 1000 })).toEqual({
      width: 640,
      height: 213,
      stageHeight: 213,
      scrolls: false,
    })
    expect(viewerFit(stage, { width: 9000, height: 1000 })).toEqual({
      width: 640,
      height: 71,
      stageHeight: 160,
      scrolls: false,
    })
  })

  it('fits a strip by height when even its full width is taller than the stage', () => {
    expect(viewerFit({ width: 700, height: 280 }, { width: 2100, height: 1000 })).toEqual({
      width: 588,
      height: 280,
      stageHeight: 280,
      scrolls: false,
    })
  })
})
