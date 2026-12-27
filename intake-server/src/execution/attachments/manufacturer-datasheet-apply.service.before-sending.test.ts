import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { asks, otherFile, startDatasheets } from '#test/support/datasheet-run.ts'
import type { Call, Instead } from '#test/support/fake-inventory.ts'
import { PAGES } from '#test/support/manufacturer-datasheets.ts'

useSystemClock()

const UNAVAILABLE = { status: 503, body: {} }
const lists = (call: Call) => asks(call, 'list_manufacturer_part_attachments')

describe('manufacturer-datasheet-apply.service, by what is read before an upload', () => {
  test('a datasheet found just before the upload is left, and its book is not sent either', async () => {
    const run = await startDatasheets('held', PAGES)
    run.inventory.records.set('attachment:900', otherFile('Datasheet from the maker'))
    await run.apply()

    assert.lengthOf(run.uploads(), 0)
    assert.deepInclude(await run.datasheet(), { certainty: 'none', conflict: 'datasheet_present' })
    assert.deepInclude(await run.book(), { certainty: 'none', ruledOutBy: 'not_made' })
  })

  test('one added between the pages and their book keeps the book off', async () => {
    const run = await startDatasheets('held', PAGES)
    let listed = 0
    run.answer((call) => {
      if (lists(call) && ++listed === 1) {
        run.inventory.records.set('attachment:900', otherFile('Datasheet'))
      }
      return undefined
    })
    await run.apply()

    assert.lengthOf(run.uploads(), 1)
    assert.strictEqual((await run.datasheet()).certainty, 'confirmed')
    assert.strictEqual((await run.book()).conflict, 'datasheet_present')
  })

  test('another file does not count as a datasheet', async () => {
    const run = await startDatasheets()
    run.inventory.records.set('attachment:900', otherFile('Drawing'))
    await run.apply()
    assert.strictEqual((await run.datasheet()).certainty, 'confirmed')
  })

  test('nothing is sent unless the manufacturer part answers and its whole list is read', async () => {
    const part = ([method]: Call) => method === 'readSupported'
    const short = { status: 200, body: { count: 2, next: null, previous: null, results: [] } }
    const unread: [(call: Call) => boolean, ReturnType<Instead>][] = [
      [part, UNAVAILABLE],
      [part, { status: 200, body: { pk: '89' } }],
      [part, { status: 200, body: [] }],
      [part, 'drop'],
      [lists, UNAVAILABLE],
      [lists, { status: 200, body: {} }],
      [lists, short],
      [lists, 'drop'],
    ]
    for (const [asked, reply] of unread) {
      const run = await startDatasheets()
      run.answer((call) => (asked(call) ? reply : undefined))
      await run.apply()
      assert.lengthOf(run.uploads(), 0)
      assert.deepInclude(await run.datasheet(), { certainty: 'none', conflict: null })
    }
  })

  test('no file is read from a server with no media store', async () => {
    const run = await startDatasheets()
    await expect(run.apply([], { mediaStore: undefined })).rejects.toThrow(
      'media_storage_unavailable',
    )
    assert.lengthOf(run.uploads(), 0)
  })
})
