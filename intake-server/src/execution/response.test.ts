import { assert, test, describe } from 'vitest'
import { recordGone } from '#/execution/response.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'

describe('response', () => {
  function bytes(body: unknown) {
    return Buffer.from(JSON.stringify(body))
  }

  function recorded(name: string) {
    const { status, body } = caseNamed(name).response
    return { status, bytes: bytes(body) }
  }

  test('a recorded deleted-record read says the record is gone, for its own model only', () => {
    for (const [name, model, other] of [
      ['stock_read_deleted', 'StockItem', 'Part'],
      ['stock_read_deleted_reader', 'StockItem', 'Part'],
      ['part_read_deleted', 'Part', 'StockItem'],
      ['attachment_read_deleted', 'Attachment', 'Part'],
    ] as const) {
      const read = recorded(name)
      assert.strictEqual(recordGone(read.status, read.bytes, model), true, name)
      assert.strictEqual(recordGone(read.status, read.bytes, other), false, `${name} as ${other}`)
    }
  })

  test('no other 404 says a record is gone', () => {
    const legacy = recorded('legacy_stock_attachment_route')
    for (const [status, body] of [
      [legacy.status, legacy.bytes],
      // DRF's generic NotFound, and a proxy or plugin page in front of the API.
      [404, bytes({ detail: 'Not found.' })],
      [404, bytes({ detail: 'No StockItem matches the given query.', hint: 'x' })],
      [404, Buffer.from('<html>Not Found</html>')],
      [404, Buffer.alloc(0)],
      [410, bytes({ detail: 'No StockItem matches the given query.' })],
    ] as const) {
      assert.strictEqual(recordGone(status, body, 'StockItem'), false, body.toString())
    }
  })
})
