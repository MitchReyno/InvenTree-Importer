import { assert, describe, expect, test } from 'vitest'
import {
  inventoryBody,
  recordGone,
  refusedFields,
  responseObject,
  responsePk,
  stockMatches,
} from '#/execution/response.ts'
import type { StockOperation } from '#/execution/plan.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'

useSystemClock()

/** A reply of `chunks` that then ends, or stays open; `cancel` is what cancelling it does. */
function reply(chunks: string[], { open = false, cancel = async () => {} } = {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(Buffer.from(chunk))
      }
      if (!open) {
        controller.close()
      }
    },
    cancel,
  })
  return new Response(body)
}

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

  test('a body is read whole up to its limit, and no further', async () => {
    assert.strictEqual((await inventoryBody(reply(['ab', 'cd']), 4)).toString(), 'abcd')
    assert.lengthOf(await inventoryBody(new Response(null)), 0)
    await expect(inventoryBody(reply(['ab', 'cd']), 3)).rejects.toThrow('inventory_body_limit')
    for (const [bytes, timeout] of [
      [-1, 5000],
      [20 * 1024 * 1024 + 8193, 5000],
      [4, 0],
      [4, 45_017],
    ] as const) {
      await expect(inventoryBody(reply([]), bytes, timeout)).rejects.toThrow(
        'inventory_body_policy_invalid',
      )
    }
  })

  test('a body still open at its deadline is refused', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const read = inventoryBody(reply(['ab'], { open: true }), 4, 100)
    manual.advance(100)

    await expect(read).rejects.toThrow('inventory_body_timeout')
  })

  test('a body that may hold a large file has longer to arrive', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const read = inventoryBody(reply(['ab'], { open: true }), 10 * 1024 * 1024)
    assert.strictEqual(manual.nextAt(), 25_000)
    manual.advance(25_000)

    await expect(read).rejects.toThrow('inventory_body_timeout')
  })

  test('a cancel that fails or never settles does not change how a read ends', async () => {
    const never = () => new Promise<void>(() => {})
    const failing = () => Promise.reject(new Error('cancel'))
    for (const cancel of [never, failing]) {
      await expect(inventoryBody(reply(['abc'], { open: true, cancel }), 2)).rejects.toThrow(
        'inventory_body_limit',
      )
    }
  })

  test('a reply must be one UTF-8 JSON object with no repeated name', () => {
    assert.deepEqual(responseObject(Buffer.from('{"pk":5}')), { pk: 5 })
    for (const text of ['[]', 'null', '"a"', '{', '{"pk":5,"pk":6}']) {
      assert.throws(() => responseObject(Buffer.from(text)))
    }
    assert.throws(() => responseObject(Buffer.from([0x7b, 0xff, 0x7d])))
  })

  test('a refusal names the fields it is about', () => {
    const refused = (name: string) => refusedFields(bytes(caseNamed(name).response.body))
    assert.deepEqual(refused('template_create_units_invalid'), ['units'])
    assert.deepEqual(refused('template_create_duplicate_name'), ['name'])
    // A rule over several fields names none of them, whichever of its headings InvenTree uses.
    assert.deepEqual(refused('category_create_duplicate_under_parent'), [])
    const taken = { __all__: ['Part with this Name, IPN and Revision already exists.'] }
    assert.deepEqual(refusedFields(bytes(taken)), [])
    const many = Object.fromEntries([...'abcdefghij'].map((name) => [name, ['Invalid']]))
    assert.lengthOf(refusedFields(bytes(many)), 8)
    assert.deepEqual(refusedFields(bytes({ 'not a field': ['x'], units: ['x'] })), ['units'])
    for (const unreadable of [null, Buffer.from('<html>'), bytes(['units'])]) {
      assert.deepEqual(refusedFields(unreadable), [])
    }
  })

  test('a PK is a positive whole number, as a number or its own text', () => {
    assert.strictEqual(responsePk(5), '5')
    assert.strictEqual(responsePk('5'), '5')
    for (const value of [0, -1, 5.5, 2 ** 53, '05', '', null]) {
      assert.throws(() => responsePk(value), undefined, undefined, String(value))
    }
  })

  test('stock matches only with its own Part, place, quantity and barcode', () => {
    const operation = { part: '9', location: '3', quantity: '10', barcode: 'key' } as StockOperation
    const row = { part: 9, location: 3, quantity: '10', barcode: 'key' }

    assert.isTrue(stockMatches(row, operation))
    assert.isTrue(stockMatches({ ...row, location: null }, { ...operation, location: null }))
    for (const change of [
      { part: 8 },
      { location: 4 },
      { location: null },
      { quantity: '11' },
      { barcode: 'other' },
    ]) {
      assert.isFalse(stockMatches({ ...row, ...change }, operation), JSON.stringify(change))
    }
  })
})
