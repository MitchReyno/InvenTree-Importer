import { assert, test, describe } from 'vitest'
import { approvedTagNamesValid, approvedTagsPresent, tagSetsMatch } from '#/inventory/tags.ts'

describe('tags', () => {
  test('names InvenTree takes as one tag are refused together', () => {
    const refused = [
      ['SMD', 'smd'],
      ['Résistance', 'RÉSISTANCE'],
      ['10\u00b5F', '10\u03bcF'],
    ]
    for (const pair of refused) {
      assert.isFalse(approvedTagNamesValid(pair), pair.join(' / '))
    }
    assert.isTrue(approvedTagNamesValid(['reel', 'reels', '10\u03a9', '10\u2126']))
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

  test('a Part has the tags asked for in the spelling InvenTree already had', () => {
    assert.isTrue(approvedTagsPresent(['nos', '10\u00b5F'], ['10\u03bcF', 'NOS', 'SMD']))
    assert.isFalse(approvedTagsPresent(['nos', 'reel'], ['NOS']))
    assert.isFalse(approvedTagsPresent(['nos'], ['NOS', 4]))
    assert.isFalse(approvedTagsPresent([], undefined))
  })
})
