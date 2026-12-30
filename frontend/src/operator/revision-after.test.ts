import { expect, it } from 'vitest'
import { revisionAfter } from './revision-after'

it('is one later, exactly, however large the revision is', () => {
  expect(revisionAfter('4')).toBe('5')
  expect(revisionAfter('9007199254740993')).toBe('9007199254740994')
})
