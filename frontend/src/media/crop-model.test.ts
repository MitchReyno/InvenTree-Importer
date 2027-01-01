import { describe, expect, it } from 'vitest'
import type { RotatedMediaRecipeDto } from '@invimport/contracts/media'
import { mediaId, photoVersion } from '#/test/media-evidence'
import { cropAspect, cropRecipe, sameRotatedRecipe } from './crop-model'

const version = photoVersion(5, 1)
const FRAME = { centerX: 2000, centerY: 1500, width: 800, height: 600, degrees: 0 }

describe('cropRecipe', () => {
  it('describes the frame exactly, on the page it was drawn on', () => {
    expect(cropRecipe(version, 1, { ...FRAME, centerX: 2000.25 }, '4:3')).toEqual({
      version: 'documentary-rotated-region/1',
      source_version_id: mediaId(5),
      source_digest: version.digest,
      page: 1,
      source_width: 4000,
      source_height: 3000,
      center_x_micro: '2000250000',
      center_y_micro: '1500000000',
      width_micro: '800000000',
      height_micro: '600000000',
      rotation_millidegrees: 0,
      output_width: 800,
      output_height: 600,
      aspect_ratio: { width: 4, height: 3 },
    })
  })

  it('keeps the angle within one turn, whichever way it was turned', () => {
    const angle = (degrees: number) =>
      cropRecipe(version, 1, { ...FRAME, degrees }, 'free').rotation_millidegrees

    expect([0, 10.5, -10, 370, 360, -360].map(angle)).toEqual([0, 10500, 350000, 10000, 0, 0])
  })

  it('refuses a frame that is off the page, or no frame', () => {
    const cut = (change: Partial<typeof FRAME>, page = 1, aspect: '1:1' | 'free' = 'free') =>
      cropRecipe(version, page, { ...FRAME, ...change }, aspect)

    expect(cut({}).aspect_ratio).toBeNull()
    expect(() => cut({}, 2)).toThrow('invalid_crop_frame')
    expect(() => cut({ width: Number.NaN })).toThrow('invalid_crop_frame')
    expect(() => cut({ centerX: 100 })).toThrow('rotated_region_outside_source')
    expect(() => cut({ width: 0 })).toThrow('invalid_rotated_region_dimensions')
    expect(() => cut({}, 1, '1:1')).toThrow('rotated_region_aspect_changed')
  })

  it('reads each aspect as a ratio, and free as none', () => {
    expect(cropAspect('16:9')).toEqual({ width: 16, height: 9 })
    expect(cropAspect('free')).toBeNull()
  })
})

describe('sameRotatedRecipe', () => {
  const recipe = cropRecipe(version, 1, FRAME, '4:3')

  it.each<Partial<RotatedMediaRecipeDto>>([
    { source_version_id: mediaId(6) },
    { source_digest: 'b'.repeat(64) },
    { page: 2 },
    { source_width: 1 },
    { source_height: 1 },
    { center_x_micro: '1' },
    { center_y_micro: '1' },
    { width_micro: '1' },
    { height_micro: '1' },
    { rotation_millidegrees: 1 },
    { output_width: 1 },
    { output_height: 1 },
    { aspect_ratio: null },
    { aspect_ratio: { width: 4, height: 9 } },
    { aspect_ratio: { width: 9, height: 3 } },
  ])('tells a crop that differs by %o', (change) => {
    expect(sameRotatedRecipe(recipe, { ...recipe })).toBe(true)
    expect(sameRotatedRecipe(recipe, { ...recipe, ...change })).toBe(false)
  })
})
