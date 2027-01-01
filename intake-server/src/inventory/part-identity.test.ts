import { assert, describe, test } from 'vitest'
import { partIdentitySatisfies } from './part-identity.ts'

describe('part-identity', () => {
  test('without approved tags the read is the same category and no tags at all', () => {
    assert.isTrue(partIdentitySatisfies({ category_id: '7' }, { category_id: '7' }))
    assert.isFalse(partIdentitySatisfies({ category_id: '8' }, { category_id: '7' }))
    assert.isFalse(partIdentitySatisfies({ category_id: 7 }, { category_id: '7' }))
    assert.isFalse(partIdentitySatisfies({ category_id: '7', tags: [] }, { category_id: '7' }))
  })

  test('approved tags must all be present; others and letter case may differ', () => {
    const expected = { category_id: '7', tags: ['Timer', 'Ω'] }

    assert.isTrue(partIdentitySatisfies({ category_id: '7', tags: ['Ω', 'x', 'timer'] }, expected))
    assert.isFalse(partIdentitySatisfies({ category_id: '7', tags: ['timer'] }, expected))
    assert.isFalse(partIdentitySatisfies({ category_id: '7' }, expected))
    assert.isTrue(
      partIdentitySatisfies({ category_id: '7', tags: ['x'] }, { category_id: '7', tags: [] }),
    )
  })

  test('a Part that lost its category, or never had one, is not one with the expected category', () => {
    for (const expected of [{ category_id: '7' }, { category_id: '7', tags: [] }]) {
      const tags = expected.tags
      assert.isTrue(partIdentitySatisfies({ category_id: '7', ...(tags && { tags }) }, expected))
      assert.isFalse(partIdentitySatisfies({ category_id: null, ...(tags && { tags }) }, expected))
    }
  })

  test('anything but a plain identity is refused', () => {
    const expected = { category_id: '7' }
    for (const observed of [null, undefined, '7', [], [{ category_id: '7' }], {}]) {
      assert.isFalse(partIdentitySatisfies(observed, expected), JSON.stringify(observed))
    }
    assert.isFalse(partIdentitySatisfies({ category_id: '7', name: 'x' }, expected))
  })
})
