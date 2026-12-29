import { createHash } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { objectBody, recordingsOf, type RecordedStep } from '#test/support/inventree-recordings.ts'
import { readsAsHtml, storedText } from './stored-text.ts'

describe('inventree-1.7.8-order-recordings', () => {
  // What purchase orders rest on, as a running server answered. A re-recording that changes one of
  // these facts fails here.

  const { caseNamed, sequenceNamed } = recordingsOf('1.7.8')

  const PENDING = 10
  const PLACED = 20
  const ON_HOLD = 25
  const COMPLETE = 30
  const CANCELLED = 40

  function stepsOf<const Names extends readonly string[]>(name: string, names: Names) {
    const { steps } = sequenceNamed(name)
    assert.strictEqual(steps.length, names.length, name)
    return Object.fromEntries(names.map((key, index) => [key, steps[index]!])) as Record<
      Names[number],
      RecordedStep
    >
  }

  const statusesOf = (name: string) =>
    sequenceNamed(name).steps.map(({ response }) => response.status)
  const sentTo = (step: RecordedStep) => step.request.body as Record<string, unknown>
  const rowsOf = (step: RecordedStep) => objectBody(step).results as Record<string, unknown>[]
  const received = (step: RecordedStep) => {
    const rows = step.response.body as Record<string, unknown>[]
    assert.strictEqual(rows.length, 1)
    return rows[0]!
  }

  test('an order keeps its supplier number, date, currency and tag, and InvenTree numbers it', () => {
    const { full, minimal, marks, bare, closed, plain, tagged, reader } = stepsOf(
      'sequence_order_create',
      ['full', 'minimal', 'marks', 'bare', 'closed', 'plain', 'tagged', 'reader'],
    )
    const order = objectBody(full)
    assert.strictEqual(full.response.status, 201)
    for (const key of ['supplier', 'supplier_reference', 'creation_date', 'order_currency']) {
      assert.strictEqual(order[key], sentTo(full)[key], key)
    }
    assert.match(order.reference as string, /^PO-\d{4}$/)
    assert.strictEqual(order.status, PENDING)
    assert.strictEqual(objectBody(minimal).creation_date, '2026-12-29')
    assert.strictEqual(objectBody(marks).description, sentTo(marks).description)
    for (const step of [bare, closed]) {
      assert.strictEqual(objectBody(step).supplier_reference, sentTo(step).supplier_reference)
    }
    assert.notProperty(objectBody(plain), 'tags')
    assert.deepEqual(objectBody(tagged).tags, sentTo(full).tags)
    assert.strictEqual(reader.response.status, 200)
  })

  test('a refused order names its field, and a tag that is too long is a server error', () => {
    assert.deepEqual(
      statusesOf('sequence_order_create_refused'),
      [400, 400, 400, 400, 400, 400, 400, 400, 400, 500, 403, 400],
    )
    const { steps } = sequenceNamed('sequence_order_create_refused')
    const fields = steps
      .filter(({ response }) => response.status === 400)
      .map((step) => Object.keys(objectBody(step)))
    assert.deepEqual(fields, [
      ['description'],
      ...Array.from({ length: 4 }, () => ['supplier_reference']),
      ['reference'],
      ['supplier_reference'],
      ['supplier'],
      ['order_currency'],
      ['responsible'],
    ])
    for (const step of steps.slice(0, 5)) {
      const text = sentTo(step).description ?? sentTo(step).supplier_reference
      assert.isTrue(readsAsHtml(text as string) || storedText(text as string) !== text)
      assert.deepEqual(Object.values(objectBody(step)), [['Remove HTML tags from this value']])
    }
  })

  test('a tag finds its order exactly, apart from letter case, and a search finds any part', () => {
    const counts = sequenceNamed('sequence_order_lookup').steps.map((step) => rowsOf(step).length)
    assert.deepEqual(counts, [1, 1, 0, 1, 1, 3, 0])
  })

  test("a duplicate has the order's tag and supplier number only when the request sends them", () => {
    const { copy, copyTags, found, filled, both, sameNumber } = stepsOf(
      'sequence_order_duplicate',
      ['copy', 'copyTags', 'found', 'filled', 'both', 'sameNumber'],
    )
    assert.strictEqual(copy.response.status, 201)
    assert.deepEqual(objectBody(copyTags).tags, [])
    assert.strictEqual(rowsOf(found).length, 1)
    assert.strictEqual(filled.response.status, 201)
    assert.strictEqual(rowsOf(both).length, 2)
    const numbers = rowsOf(sameNumber).map((row) => row.supplier_reference)
    assert.deepEqual(numbers, ['OR-1001', 'OR-1001'])
  })

  test("an order's date stays as made, and an edited line needs its order and part", () => {
    const steps = stepsOf('sequence_order_edit', [
      'order',
      'redate',
      'orderAfter',
      'line',
      'partial',
      'edit',
      'lineAfter',
    ])
    assert.notStrictEqual(sentTo(steps.redate).creation_date, sentTo(steps.order).creation_date)
    assert.strictEqual(steps.redate.response.status, 200)
    assert.strictEqual(
      objectBody(steps.orderAfter).creation_date,
      sentTo(steps.order).creation_date,
    )
    assert.strictEqual(steps.partial.response.status, 400)
    assert.strictEqual(steps.edit.response.status, 200)
    assert.strictEqual(objectBody(steps.line).purchase_price, 0.25)
    // Its supplier part has no price breaks, so there is nothing to reprice it from.
    assert.strictEqual(objectBody(steps.lineAfter).purchase_price, 0.25)
  })

  test('lines of one supplier part stay apart only when merging is refused', () => {
    const { first, second, listed } = stepsOf('sequence_order_line_create', [
      'first',
      'second',
      'pack',
      'listed',
    ])
    assert.strictEqual(sentTo(first).part, sentTo(second).part)
    assert.deepEqual(
      rowsOf(listed).map(({ reference, quantity }) => ({ reference, quantity })),
      sequenceNamed('sequence_order_line_create')
        .steps.slice(0, 3)
        .map((step) => {
          const { reference, quantity } = sentTo(step)
          return { reference, quantity }
        }),
    )
    const { kept, merged } = stepsOf('sequence_order_line_merged', ['kept', 'merged'])
    assert.strictEqual(merged.response.status, 201)
    assert.strictEqual(objectBody(merged).pk, objectBody(kept).pk)
    assert.strictEqual(objectBody(merged).reference, sentTo(kept).reference)
  })

  test('a refused line is not on the order, and numbers that are too precise are rounded', () => {
    const { steps } = sequenceNamed('sequence_order_line_refused')
    const refused = steps.slice(0, 5)
    const [price, quantity, listed] = steps.slice(5)
    assert.deepEqual(
      refused.map(({ response }) => response.status),
      [400, 400, 400, 400, 403],
    )
    const kept = new Map(rowsOf(listed!).map((row) => [row.reference, row]))
    // The three lines there before, and the two that were taken.
    assert.strictEqual(kept.size, 5)
    for (const step of refused.slice(0, 4)) {
      assert.isFalse(kept.has(sentTo(step).reference))
    }
    assert.strictEqual(sentTo(price!).purchase_price, '0.1234567')
    assert.strictEqual(kept.get(sentTo(price!).reference)?.purchase_price, 0.123457)
    // The create echoes the quantity it was sent. Only a read shows what was kept.
    assert.strictEqual(objectBody(quantity!).quantity, 1.123456)
    assert.strictEqual(kept.get(sentTo(quantity!).reference)?.quantity, 1.12346)
  })

  test('an order is issued once, and nothing is received or completed before that', () => {
    assert.deepEqual(statusesOf('sequence_order_issue'), [400, 400, 403, 201, 200, 400])
    const again = sequenceNamed('sequence_order_issue').steps.at(-1)!
    assert.strictEqual(objectBody(again).state, PLACED)
    const [complete, after] = sequenceNamed('sequence_order_complete_pending').steps
    assert.strictEqual(complete!.response.status, 400)
    assert.strictEqual(objectBody(complete!).state, PENDING)
    assert.strictEqual(objectBody(after!).status, PENDING)
  })

  test('a receive makes the item with its key, and the same key is refused without a second item', () => {
    const { bare, reader, made, line, item, scan, again, after, more, over } = stepsOf(
      'sequence_receive',
      ['bare', 'reader', 'made', 'line', 'item', 'scan', 'again', 'after', 'more', 'over'],
    )
    assert.deepEqual(objectBody(bare), { location: ['Destination location must be specified'] })
    assert.strictEqual(reader.response.status, 403)
    const [asked] = sentTo(made).items as [Record<string, unknown>]
    const stock = received(made)
    assert.strictEqual(
      stock.barcode_hash,
      createHash('md5')
        .update(asked.barcode as string)
        .digest('hex'),
    )
    for (const [kept, sent] of Object.entries({
      quantity: 'quantity',
      location: 'location',
      status: 'status',
      batch: 'batch_code',
      packaging: 'packaging',
    })) {
      assert.strictEqual(stock[kept], asked[sent], kept)
    }
    assert.strictEqual(stock.purchase_price, objectBody(line).purchase_price)
    assert.strictEqual(objectBody(line).received, 10)
    assert.strictEqual(objectBody(item).pk, stock.pk)
    assert.strictEqual((objectBody(scan).stockitem as { pk: number }).pk, stock.pk)
    assert.deepEqual(objectBody(again), {
      items: { '0': { barcode: ['Barcode is already in use'] } },
    })
    assert.strictEqual(objectBody(after).received, 10)
    // Under another key a line is received past its quantity.
    assert.strictEqual(more.response.status, 201)
    assert.strictEqual(objectBody(over).received, 13)
  })

  test('the same receive sent twice at once makes one item, and is worded differently', () => {
    const { made, refused, line } = stepsOf('sequence_receive_twice_at_once', [
      'made',
      'refused',
      'line',
    ])
    assert.deepEqual(sentTo(made), sentTo(refused))
    assert.strictEqual(received(made).quantity, 6)
    assert.strictEqual(refused.response.status, 400)
    assert.deepEqual(objectBody(refused), { non_field_errors: ['Existing barcode found'] })
    assert.strictEqual(objectBody(line).received, 6)
  })

  test('a receive counts packs, and changes packaging, price and status as preparation expects', () => {
    const steps = stepsOf('sequence_receive_values', [
      'pack',
      'unpriced',
      'zeroLine',
      'zero',
      'virtualLine',
      'virtual',
      'virtualAfter',
      'custom',
      'converted',
    ])
    const pack = received(steps.pack)
    assert.strictEqual((sentTo(steps.pack).items as [{ quantity: number }])[0].quantity, 2)
    assert.deepEqual([pack.quantity, pack.purchase_price], [100, 0.02])
    assert.strictEqual(received(steps.unpriced).purchase_price, null)
    assert.strictEqual(objectBody(steps.zeroLine).purchase_price, 0)
    assert.strictEqual(received(steps.zero).purchase_price, null)
    assert.strictEqual(received(steps.zero).packaging, 'Reel')
    assert.deepEqual(steps.virtual.response, { status: 201, body: [] })
    assert.strictEqual(objectBody(steps.virtualAfter).received, 1)
    const custom = received(steps.custom)
    assert.deepEqual([custom.status, custom.status_custom_key], [10, 10001])
    const converted = received(steps.converted)
    assert.deepEqual(
      [converted.purchase_price, converted.purchase_price_currency],
      [1.300137, 'USD'],
    )
  })

  test('a receive InvenTree refuses names the item and its field', () => {
    const fields = sequenceNamed('sequence_receive_refused').steps.map((step) => {
      assert.strictEqual(step.response.status, 400)
      const { items } = objectBody(step) as { items: Record<string, object> }
      assert.deepEqual(Object.keys(items), ['0'])
      return Object.keys(items['0']!)
    })
    assert.deepEqual(fields, [['status'], ['batch_code'], ['quantity'], ['location']])
  })

  test('a completed order takes no line or receive, but still takes stock that names it', () => {
    const steps = stepsOf('sequence_order_complete', [
      'early',
      'deleteReceived',
      'deleteLine',
      'complete',
      'read',
      'again',
      'issue',
      'hold',
      'line',
      'lines',
      'receive',
      'stock',
    ])
    assert.deepEqual(objectBody(steps.early), {
      accept_incomplete: ['Order has incomplete line items'],
    })
    assert.strictEqual(steps.deleteReceived.response.status, 400)
    assert.strictEqual(steps.deleteLine.response.status, 204)
    // The reply says nothing of the order, so its status is read.
    assert.deepEqual(steps.complete.response, { status: 201, body: { accept_incomplete: false } })
    assert.strictEqual(objectBody(steps.read).status, COMPLETE)
    assert.strictEqual(objectBody(steps.again).state, COMPLETE)
    for (const step of [steps.issue, steps.hold]) {
      assert.strictEqual(step.response.status, 400)
      assert.strictEqual(objectBody(step).state, COMPLETE)
    }
    assert.strictEqual(steps.line.response.status, 400)
    const kept = rowsOf(steps.lines).map(({ reference }) => reference)
    assert.notInclude(kept, sentTo(steps.line).reference)
    assert.strictEqual(steps.receive.response.status, 400)
    assert.strictEqual(steps.stock.response.status, 201)
  })

  test('automatic completion ends an order with its last receive', () => {
    const { first, last, again } = stepsOf('sequence_order_auto_complete', [
      'one',
      'first',
      'two',
      'last',
      'again',
    ])
    assert.strictEqual(objectBody(first).status, PLACED)
    assert.strictEqual(objectBody(last).status, COMPLETE)
    assert.strictEqual(objectBody(again).state, COMPLETE)
  })

  test('an order on hold can be issued, and a cancelled one cannot, yet still takes a line', () => {
    assert.deepEqual(
      statusesOf('sequence_order_hold_and_cancel'),
      [201, 200, 201, 201, 200, 400, 201],
    )
    const { steps } = sequenceNamed('sequence_order_hold_and_cancel')
    assert.deepEqual(
      [steps[1], steps[2], steps[4]].map((step) => objectBody(step!).status),
      [ON_HOLD, PLACED, CANCELLED],
    )
  })

  test('stock can name an order without raising its lines, and counts pieces only when it says so', () => {
    const steps = stepsOf('sequence_stock_create_on_order', [
      'line',
      'part',
      'noPart',
      'packUnsaid',
      'pack',
      'missing',
      'order',
      'lines',
    ])
    assert.strictEqual(sentTo(steps.part).supplier_part, sentTo(steps.line).part)
    assert.strictEqual(received(steps.part).purchase_order, sentTo(steps.part).purchase_order)
    assert.strictEqual(received(steps.noPart).supplier_part, null)
    assert.deepEqual(Object.keys(objectBody(steps.packUnsaid)), ['use_pack_size'])
    assert.strictEqual(received(steps.pack).quantity, 100)
    assert.strictEqual(steps.missing.response.status, 400)
    assert.strictEqual(objectBody(steps.order).status, PENDING)
    assert.deepEqual(
      rowsOf(steps.lines).map(({ quantity, received: count }) => [quantity, count]),
      [[100, 0]],
    )
  })

  test('a deleted order reads as missing, and its lines as a filter that names nothing', () => {
    assert.deepEqual(statusesOf('sequence_order_deleted'), [204, 404, 400, 404, 400])
  })

  test('an order takes a note and a file, and both tokens read the settings it depends on', () => {
    assert.strictEqual(
      objectBody(caseNamed('note_create_on_order')).model_type,
      'order.purchaseorder',
    )
    const file = objectBody(caseNamed('order_attachment_upload'))
    assert.strictEqual(file.model_type, 'purchaseorder')
    assert.deepEqual(
      rowsOf(caseNamed('order_attachment_list')).map(({ pk }) => pk),
      [file.pk],
    )
    const settings = sequenceNamed('sequence_order_settings').steps
    for (const token of ['reader', 'writer']) {
      const read = settings.filter(({ request }) => request.token === token)
      assert.deepEqual(
        read.map(({ response }) => response.status),
        [200, 200, 200, 200],
      )
    }
  })
})
