import { assert, describe, test } from 'vitest'
import { classifyTags } from './stock-tags.ts'

const PLANNED = ['NOS', 'Vintage']
const item = (tags: unknown, pk: unknown = 5) => Buffer.from(JSON.stringify({ pk, tags }))
const classify = (bytes: Buffer, status = 200) => classifyTags(status, bytes, '5', PLANNED)

describe('stock-tags', () => {
  test('an item with no tags, the planned tags or any other set', () => {
    assert.strictEqual(classify(item([])), 'none')
    assert.strictEqual(classify(item(['vintage', 'nos'])), 'planned')
    for (const tags of [['NOS'], ['NOS', 'Vintage', 'Shelf 3'], ['Shelf 3']]) {
      assert.strictEqual(classify(item(tags)), 'other')
    }
  })

  test('only InvenTree’s own not-found reply says the item is gone', () => {
    const missing = Buffer.from('{"detail":"No StockItem matches the given query."}')
    assert.strictEqual(classify(missing, 404), 'gone')
    assert.strictEqual(classify(Buffer.from('Not Found'), 404), 'unreadable')
    assert.strictEqual(classify(missing, 403), 'unreadable')
  })

  test('a reply that is refused, broken, for another item or without a list of tags proves nothing', () => {
    assert.strictEqual(classify(item([]), 500), 'unreadable')
    assert.strictEqual(classify(Buffer.from('{')), 'unreadable')
    assert.strictEqual(classify(item([], 6)), 'unreadable')
    for (const tags of [undefined, null, 'NOS', [7], [null]]) {
      assert.strictEqual(classify(item(tags)), 'unreadable')
    }
  })
})
