import { assert, test, describe } from 'vitest'
import { tagKey } from '@invimport/contracts'
import { approvedTagNamesValid, tagSetsMatch } from '#/inventory/tags.ts'

describe('tags', () => {
  test('the shared Review tag key matches the inventory adapter duplicate policy', () => {
    const pairs: [string, string][] = [
      ['SMD', 'smd'],
      ['Bench A', 'bench a'],
      ['É', 'é'],
      ['Résistance', 'résistance'],
      ['0603', '0603'],
      ['reel', 'reels'],
    ]
    for (const [a, b] of pairs) {
      assert.strictEqual(approvedTagNamesValid([a, b]), tagKey(a) !== tagKey(b), `${a} / ${b}`)
    }
  })

  test('an item holds the planned tags in any order and case, and none beside them', () => {
    const planned = ['NOS', 'Élan', 'nsn:5961-00-123-4567']
    assert.ok(tagSetsMatch(planned, ['nsn:5961-00-123-4567', 'élan', 'nos']))
    assert.ok(tagSetsMatch(['10\u00b5F'], ['10\u03bcF']))
    assert.ok(tagSetsMatch([], []))
    for (const observed of [[], planned.slice(1), [...planned, 'Shelf 3'], ['NOS', 'Élan', 'x']]) {
      assert.ok(!tagSetsMatch(planned, observed), observed.join())
    }
  })
})
