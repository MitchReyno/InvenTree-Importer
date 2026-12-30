import { assert, describe, test } from 'vitest'
import { ToolRefusal } from './refusal.ts'
import { searchWords } from './search-words.ts'

describe('the words of a search of InvenTree', () => {
  test('are given without the space around them', () => {
    assert.strictEqual(searchWords(' surface mount '), 'surface mount')
  })

  test('are refused when blank or not plain text', () => {
    for (const search of ['  ', 'surface\nmount', 'surface\tmount', 'a\u0000b', '\ud800']) {
      assert.throws(() => searchWords(search), ToolRefusal)
    }
  })
})
