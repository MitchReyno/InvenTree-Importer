import { describe, expect, it } from 'vitest'
import {
  fieldQuestionFigureImage,
  imagesCropImage,
  mediaResource,
  observationCrop,
  photoViewCrop,
  questionFigureImage,
} from './types'

describe('media routes', () => {
  it('address each picture by its owner', () => {
    expect(mediaResource('b', 'versions', 'v')).toBe('/api/v1/batches/b/media/versions/v')
    expect(mediaResource('b', 'previews', 'p')).toBe('/api/v1/batches/b/media/previews/p')
    expect(observationCrop('b', 'o')).toBe('/api/v1/batches/b/media/observations/o/crop')
    expect(photoViewCrop('b', 'j', 'a', '7')).toBe(
      '/api/v1/batches/b/processing/sessions/j/photo-views/a/7/crop',
    )
    expect(questionFigureImage('b', 'j', 'q', 1, 'view')).toBe(
      '/api/v1/batches/b/processing/sessions/j/questions/q/figures/1/view',
    )
    expect(fieldQuestionFigureImage('b', 'p', 'date_code', 2, 'thumb')).toBe(
      '/api/v1/batches/b/processing/proposals/p/figures/date_code/2/thumb',
    )
    expect(imagesCropImage('b', 'p', 3, 'thumb')).toBe(
      '/api/v1/batches/b/processing/images/p/crops/3/thumb',
    )
  })

  it('keep an ID from changing the path', () => {
    const odd = 'a/../b?c'
    const paths = [
      mediaResource(odd, 'versions', odd),
      observationCrop(odd, odd),
      photoViewCrop(odd, odd, odd, odd),
      questionFigureImage(odd, odd, odd, 1, 'view'),
      fieldQuestionFigureImage(odd, odd, 'date_code', 1, 'view'),
      imagesCropImage(odd, odd, 1, 'view'),
    ]

    for (const path of paths) {
      expect(path).not.toContain('/../')
      expect(path).not.toContain('?')
    }
  })
})
