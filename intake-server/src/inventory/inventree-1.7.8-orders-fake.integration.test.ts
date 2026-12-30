import { attachmentMultipart } from '#/execution/attachments/part-attachment-wire.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { afterAll, assert, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { without } from '#test/fixtures/inventree-1.5.0-shared.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { recordingsOf, type RecordedStep } from '#test/support/inventree-recordings.ts'

useSystemClock()

describe('inventree-1.7.8-orders-fake', () => {
  // Replays the 1.7.8 order recordings against the owned fake. The records they name are seeded
  // under the recorded PKs, and each create's own PK is mapped to the fake's.

  type Json = Record<string, unknown>
  type Pks = Map<string, number>

  const { caseNamed, sequenceNamed } = recordingsOf('1.7.8')
  const stepsOf = (name: string) => sequenceNamed(name).steps

  const SUPPLIER = 20
  const OTHER_COMPANY = 22
  const PART = 20
  const LOCATION = 43
  const RECORDED_LOCATION = 9
  /** Supplier parts, as recorded: plain, in packs of 50, packaged, another supplier's, virtual. */
  const [PLAIN, PACK, REEL, OTHER_SUPPLIERS, VIRTUAL] = [30, 31, 32, 33, 34]
  const VIRTUAL_PART = 21
  const TODAY = () => new Date().toISOString().slice(0, 10)
  const RECORDED_DAY = '2026-12-29'

  /** What the fake leaves out of an order, a line and a stock item (tests/fixtures/README.md). */
  const LEFT_OUT = {
    order: ['total_price', 'updated_at', 'supplier_detail'],
    line: ['total_price', 'order_detail'],
    stock: ['part_detail', 'location_detail', 'location_path', 'supplier_part_detail'],
  }

  let db: Awaited<ReturnType<typeof isolatedDatabase>>
  let fake: Awaited<ReturnType<typeof inventoryFake>>
  let keys = 0

  beforeAll(async () => {
    db = await isolatedDatabase({ migrate: false })
    fake = await inventoryFake(
      db.pool,
      0,
      false,
      false,
      true,
      true,
      '127.0.0.1',
      'inventree-1.5.0-fifth',
    )
    await fake.seedMatch({
      parts: [
        { pk: PART, name: 'Order recording part 1' },
        { pk: VIRTUAL_PART, name: 'Order recording virtual' },
      ],
      supplierParts: [
        [PLAIN, PART, 'OR-1', SUPPLIER],
        [PACK, PART, 'OR-1-PACK', SUPPLIER],
        [REEL, PART, 'OR-1-REEL', SUPPLIER],
        [OTHER_SUPPLIERS, PART, 'OR-1-OTHER', 21],
        [VIRTUAL, VIRTUAL_PART, 'OR-V', SUPPLIER],
      ].map(([pk, part, sku, supplier]) => ({
        pk: pk as number,
        part: part as number,
        sku: sku as string,
        supplier: supplier as number,
        supplier_name: 'Order recording supplier',
      })),
    })
    await fake.seedCatalogue({
      companies: [
        [SUPPLIER, 'Order recording supplier', true],
        [21, 'Order recording other supplier', true],
        [OTHER_COMPANY, 'Order recording maker', false],
      ].map(([pk, name, supplies]) => ({
        pk: pk as number,
        name: name as string,
        is_supplier: supplies as boolean,
        is_manufacturer: !supplies,
      })),
    })
    await fake.packSupplierPart(String(PACK), 50)
    await fake.packSupplierPart(String(REEL), 1, 'Reel')
    await fake.makeVirtual(String(VIRTUAL_PART))
  })

  beforeEach(async () => {
    await fake.fault('none')
    await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
    await fake.setOrderSetting('PURCHASEORDER_REQUIRE_RESPONSIBLE', false)
  })

  afterAll(async () => {
    await fake?.close()
    await db?.dispose()
  })

  async function send(method: string, path: string, body?: unknown) {
    const response = await fetch(`${fake.origin}${path}`, {
      method,
      headers: {
        authorization: `Token ${FAKE_WRITER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown }
  }

  /** Sends a recorded request, naming the fake's own order and line. */
  function replay(step: RecordedStep, pks: Pks) {
    const mapped = (name: string, value: unknown) => pks.get(`${name}:${String(value)}`) ?? value
    const path = step.request.path
      .replace(/\/po\/(\d+)\//, (_all, pk: string) => `/po/${String(mapped('order', pk))}/`)
      .replace(
        /\/po-line\/(\d+)\//,
        (_all, pk: string) => `/po-line/${String(mapped('line', pk))}/`,
      )
      .replace(/order=(\d+)/, (_all, pk: string) => `order=${String(mapped('order', pk))}`)
    const body = step.request.body as Json | undefined
    const { items } = (body ?? {}) as { items?: Json[] }
    const named = body && {
      ...body,
      ...('order' in body ? { order: mapped('order', body.order) } : {}),
      ...('purchase_order' in body ? { purchase_order: mapped('order', body.purchase_order) } : {}),
      ...(body.location === RECORDED_LOCATION ? { location: LOCATION } : {}),
      ...('part' in body && path.startsWith('/api/stock/')
        ? { quantity: String(body.quantity) }
        : {}),
      ...(items
        ? {
            items: items.map((item) => ({
              ...item,
              line_item: mapped('line', item.line_item),
              ...(item.location === RECORDED_LOCATION ? { location: LOCATION } : {}),
            })),
          }
        : {}),
    }
    return send(step.request.method, path, named)
  }

  /** Replays a create of an order or line, and notes the PK it was given. */
  async function make(kind: 'order' | 'line', step: RecordedStep, pks: Pks) {
    const reply = await replay(step, pks)
    assert.strictEqual(reply.status, step.response.status, JSON.stringify(reply.body))
    const made = reply.body as Json
    pks.set(`${kind}:${String((step.response.body as Json).pk)}`, made.pk as number)
    return made
  }

  /** A recorded order, line or item as the fake would answer it. */
  function expected(kind: keyof typeof LEFT_OUT, value: unknown, own: Json): Json {
    const named: Json = {}
    for (const [name, held] of Object.entries(without(value as Json, LEFT_OUT[kind]))) {
      named[name] = held === RECORDED_DAY ? TODAY() : held
    }
    return { ...named, ...own }
  }

  /** A new order of the recorded shape. */
  async function placedOrder(lines: Json[] = [{}], place = true) {
    const order = await send('POST', '/api/order/po/', { supplier: SUPPLIER })
    const { pk } = order.body as { pk: number }
    const made: number[] = []
    for (const line of lines) {
      const reply = await send('POST', '/api/order/po-line/', {
        order: pk,
        part: PLAIN,
        quantity: 1,
        reference: 'bench-line-1',
        merge_items: false,
        auto_pricing: false,
        ...line,
      })
      assert.strictEqual(reply.status, 201, JSON.stringify(reply.body))
      made.push((reply.body as { pk: number }).pk)
    }
    if (place) {
      assert.strictEqual((await send('POST', `/api/order/po/${pk}/issue/`, {})).status, 201)
    }
    return { pk, lines: made }
  }

  function receipt(line: number, fields: Json = {}) {
    keys += 1
    const item = { line_item: line, quantity: 1, location: LOCATION, barcode: `bi1:${keys}` }
    return { items: [{ ...item, ...fields }] }
  }

  const receive = (order: number, body: unknown) =>
    send('POST', `/api/order/po/${order}/receive/`, body)

  const statusOf = async (order: number) =>
    ((await send('GET', `/api/order/po/${order}/`)).body as Json).status

  test('orders are made, read, found and refused as recorded', async () => {
    const pks: Pks = new Map()
    const created = stepsOf('sequence_order_create')
    const made: Json[] = []
    for (const step of created.slice(0, 5)) {
      const order = await make('order', step, pks)
      made.push(order)
      const { pk, reference } = order
      assert.deepEqual(order, expected('order', step.response.body, { pk, reference }))
    }
    const numbers = made.map(({ reference }) => Number(String(reference).replace('PO-', '')))
    assert.deepEqual(
      numbers,
      numbers.map((_number, index) => numbers[0]! + index),
    )
    const read = await replay(created[5]!, pks)
    const { pk, reference } = made[0]!
    assert.deepEqual(read.body, expected('order', created[5]!.response.body, { pk, reference }))

    for (const step of stepsOf('sequence_order_lookup')) {
      const listed = (await replay(step, pks)).body as { count: number; results: Json[] }
      const recorded = step.response.body as { count: number; results: Json[] }
      assert.strictEqual(listed.count, recorded.count, step.request.path)
      assert.deepEqual(
        listed.results.map((row) => row.pk),
        recorded.results.map((row) => pks.get(`order:${String(row.pk)}`)),
      )
      assert.deepEqual(
        listed.results.map(Object.keys).map((names) => names.sort()),
        [...recorded.results.map((row) => Object.keys(without(row, LEFT_OUT.order)).sort())],
      )
    }

    const refused = stepsOf('sequence_order_create_refused')
    // The marks refused with a second field, a number the app never sends, a tag no order carries,
    // the reader's own refusal and the setting, which the next lines turn on.
    for (const index of [1, 2, 3, 4, 6, 7, 8]) {
      const reply = await replay(refused[index]!, pks)
      assert.deepEqual(reply, {
        status: refused[index]!.response.status,
        body: refused[index]!.response.body,
      })
    }
    await fake.setOrderSetting('PURCHASEORDER_REQUIRE_RESPONSIBLE', true)
    assert.deepEqual((await replay(refused[11]!, pks)).body, refused[11]!.response.body)
  })

  test('lines are made, listed and refused as recorded, and nothing makes one unique', async () => {
    const pks: Pks = new Map()
    await make('order', stepsOf('sequence_order_create')[0]!, pks)
    const order = pks.get('order:61')!
    const created = stepsOf('sequence_order_line_create')
    for (const step of created.slice(0, 3)) {
      const line = await make('line', step, pks)
      assert.deepEqual(line, expected('line', step.response.body, { pk: line.pk, order }))
    }
    const listed = (await replay(created[3]!, pks)).body as { results: Json[] }
    const recorded = (created[3]!.response.body as { results: Json[] }).results
    assert.deepEqual(
      listed.results,
      recorded.map((row) =>
        expected('line', row, { pk: pks.get(`line:${String(row.pk)}`), order }),
      ),
    )
    const refused = stepsOf('sequence_order_line_refused')
    for (const step of refused.slice(0, 4).filter((_step, index) => index !== 2)) {
      const reply = await replay(step, pks)
      assert.deepEqual(reply, { status: step.response.status, body: step.response.body })
    }
    const again = await replay(created[0]!, pks)
    assert.strictEqual(again.status, 201)
    const { count } = (await replay(created[3]!, pks)).body as { count: number }
    assert.strictEqual(count, 4)
  })

  test('an order moves between statuses as recorded', async () => {
    const pks: Pks = new Map()
    await make('order', stepsOf('sequence_order_create')[0]!, pks)
    const order = pks.get('order:61')!
    await make('line', stepsOf('sequence_order_line_create')[0]!, pks)
    const issue = stepsOf('sequence_order_issue')
    // The third was sent by the reader, whose writes the fake doesn't model.
    for (const step of [issue[0]!, issue[1]!, issue[3]!, issue[4]!, issue[5]!]) {
      const reply = await replay(step, pks)
      assert.strictEqual(reply.status, step.response.status)
      const recorded = step.response.body as Json
      if (reply.status === 400) {
        assert.deepEqual(reply.body, recorded)
        continue
      }
      const { reference } = reply.body as Json
      const own = { pk: order, reference, line_items: 1 }
      assert.deepEqual(reply.body, expected('order', recorded, own))
    }

    await receive(order, receipt(pks.get('line:84')!, { quantity: 10 }))
    const complete = stepsOf('sequence_order_complete')
    for (const index of [3, 5, 6, 8, 10]) {
      const step = complete[index]!
      pks.set('line:85', pks.get('line:84')!)
      const reply = await replay(step, pks)
      assert.deepEqual(reply, { status: step.response.status, body: step.response.body })
    }
    const done = (await send('GET', `/api/order/po/${order}/`)).body as Json
    assert.include(done, { status: 30, status_text: 'Complete', complete_date: TODAY() })

    const pending = await placedOrder([], false)
    pks.set('order:70', pending.pk)
    const early = stepsOf('sequence_order_complete_pending')[0]!
    assert.deepEqual((await replay(early, pks)).body, early.response.body)

    const held = await placedOrder([], false)
    pks.set('order:73', held.pk)
    await fake.changeOrder(String(held.pk), 'hold')
    assert.strictEqual(await statusOf(held.pk), 25)
    const moves = stepsOf('sequence_order_hold_and_cancel')
    assert.strictEqual((await replay(moves[2]!, pks)).status, 201)
    await fake.changeOrder(String(held.pk), 'cancel')
    assert.deepEqual((await replay(moves[5]!, pks)).body, moves[5]!.response.body)
    assert.strictEqual((await replay(moves[6]!, pks)).status, 201)
    await expect(fake.changeOrder(String(held.pk), 'issue')).rejects.toThrow(
      'fake_order_action_refused:issue',
    )
  })

  test('a line is received once for each key, and may take more than was ordered', async () => {
    const pks: Pks = new Map()
    await make('order', stepsOf('sequence_order_create')[0]!, pks)
    const order = pks.get('order:61')!
    await make('line', stepsOf('sequence_order_line_create')[0]!, pks)
    await send('POST', `/api/order/po/${order}/issue/`, {})
    const steps = stepsOf('sequence_receive')
    // The recorded receipt's note is empty, and the app sends none.
    const sent = structuredClone(steps[2]!)
    delete (sent.request.body as { items: Json[] }).items[0]!.note
    const received = await replay(sent, pks)
    const [item] = received.body as Json[]
    const [recorded] = steps[2]!.response.body as Json[]
    const { pk, creation_date, purchase_order_reference } = item!
    const stamped = { pk, creation_date, purchase_order_reference }
    const shown = without(recorded!, [...LEFT_OUT.stock, 'updated'])
    assert.strictEqual(received.status, 201)
    assert.deepEqual(without(item!, ['updated']), {
      ...shown,
      ...stamped,
      purchase_order: order,
      location: LOCATION,
    })
    assert.deepEqual((await send('GET', `/api/stock/${String(pk)}/`)).body, item)

    const again = await replay(sent, pks)
    assert.deepEqual(again, { status: 400, body: steps[6]!.response.body })
    await fake.fault('order_receive_raced')
    const raced = stepsOf('sequence_receive_twice_at_once')[1]!.response
    assert.deepEqual(await replay(sent, pks), { status: raced.status, body: raced.body })
    assert.strictEqual((await replay(steps[8]!, pks)).status, 201)
    const [stored] = (await fake.orders()).filter((each) => each.pk === order)
    assert.strictEqual((stored!.lines as Json[])[0]!.received, 13)
    const scanned = await send('POST', '/api/barcode/', {
      barcode: (sent.request.body as { items: Json[] }).items[0]!.barcode,
    })
    assert.strictEqual(((scanned.body as Json).stockitem as Json).pk, pk)
    const line = await replay(steps[9]!, pks)
    const own = { pk: pks.get('line:84'), order }
    assert.deepEqual(line.body, expected('line', steps[9]!.response.body, own))
  })

  test('packs, prices, packaging and virtual parts are received as recorded', async () => {
    const steps = stepsOf('sequence_receive_values')
    const order = await placedOrder([
      { part: PACK, quantity: 2, purchase_price: '1.000000', purchase_price_currency: 'AUD' },
      { quantity: 5 },
      { part: REEL, quantity: 4, purchase_price: '0', purchase_price_currency: 'AUD' },
      { part: VIRTUAL },
    ])
    for (const [index, step] of [
      [0, steps[0]!],
      [1, steps[1]!],
      [2, steps[3]!],
    ] as const) {
      const [sent] = (step.request.body as { items: Json[] }).items
      const body = receipt(order.lines[index]!, { quantity: sent!.quantity })
      const [item] = (await receive(order.pk, body)).body as Json[]
      const [recorded] = step.response.body as Json[]
      for (const name of ['quantity', 'packaging', 'purchase_price', 'purchase_price_currency']) {
        assert.strictEqual(item![name], recorded![name], `${index} ${name}`)
      }
    }
    const nothing = await receive(order.pk, receipt(order.lines[3]!))
    assert.deepEqual(nothing, { status: 201, body: [] })
    const [stored] = (await fake.orders()).filter((each) => each.pk === order.pk)
    assert.deepEqual(
      (stored!.lines as Json[]).map((line) => line.received),
      [2, 5, 4, 1],
    )
  })

  test('a refused receipt names its field and stores nothing', async () => {
    const order = await placedOrder()
    const pks: Pks = new Map([
      ['order:61', order.pk],
      ['line:92', order.lines[0]!],
    ])
    const before = await fake.items()
    for (const step of stepsOf('sequence_receive_refused')) {
      const reply = await replay(step, pks)
      assert.deepEqual(reply, { status: step.response.status, body: step.response.body })
    }
    assert.deepEqual(await fake.items(), before)
    assert.strictEqual((await receive(99999999, receipt(order.lines[0]!))).status, 404)
    // Two refusals at once, and two lines in one request, are unrecorded.
    const twice = receipt(order.lines[0]!, { quantity: 0, status: 12345 })
    assert.strictEqual((await receive(order.pk, twice)).status, 501)
    const both = { items: [receipt(1).items[0], receipt(2).items[0]] }
    assert.strictEqual((await receive(order.pk, both)).status, 501)
  })

  test('the last receipt completes an order only while the setting is on', async () => {
    const [kept, closed] = [await placedOrder(), await placedOrder([{}, {}])]
    await receive(kept.pk, receipt(kept.lines[0]!))
    assert.strictEqual(await statusOf(kept.pk), 20)
    await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', true)
    await receive(closed.pk, receipt(closed.lines[0]!))
    assert.strictEqual(await statusOf(closed.pk), 20)
    const last = receipt(closed.lines[1]!)
    await receive(closed.pk, last)
    assert.strictEqual(await statusOf(closed.pk), 30)
    // A repeat that raced the last receipt loaded the order before it was complete.
    await fake.fault('order_receive_raced')
    const raced = stepsOf('sequence_receive_twice_at_once')[1]!.response
    assert.deepEqual((await receive(closed.pk, last)).body, raced.body)
    const pending = await placedOrder([{}], false)
    const early = receipt(pending.lines[0]!, { barcode: last.items[0]!.barcode })
    assert.notDeepEqual((await receive(pending.pk, early)).body, raced.body)
    // A virtual part's barcode is never stored, so it can't be taken.
    const virtual = await placedOrder([{ part: VIRTUAL }])
    const taken = receipt(virtual.lines[0]!, { barcode: last.items[0]!.barcode })
    assert.deepEqual(await receive(virtual.pk, taken), { status: 201, body: [] })
    const setting = await send('GET', '/api/settings/global/PURCHASEORDER_AUTO_COMPLETE/')
    assert.deepEqual(setting.body, { key: 'PURCHASEORDER_AUTO_COMPLETE', value: true })
  })

  test('an order’s file is stored, listed and served as recorded, and goes with the order', async () => {
    const order = await placedOrder([], false)
    const upload = async (name: string) => {
      const { body, contentType } = attachmentMultipart({
        seed: name,
        model: 'purchaseorder',
        modelPk: String(order.pk),
        comment: 'Order recording',
        filename: name,
        mediaType: 'application/zip',
        bytes: Buffer.from('zip bytes'),
      })
      const headers = { authorization: `Token ${FAKE_WRITER_TOKEN}`, 'content-type': contentType }
      const sent = { method: 'POST', headers, body: new Uint8Array(body) }
      const response = await fetch(`${fake.origin}/api/attachment/`, sent)
      assert.strictEqual(response.status, 201)
      return (await response.json()) as Json
    }
    const recorded = caseNamed('order_attachment_upload').response.body as Json
    const [first, second] = [await upload('order-recording.zip'), await upload('other.zip')]
    const attachment = `/media/attachments/purchaseorder/${order.pk}/order-recording.zip`
    assert.deepEqual(Object.keys(first).sort(), Object.keys(recorded).sort())
    assert.include(first, { attachment, model_type: 'purchaseorder', model_id: order.pk })

    const list = `/api/attachment/?model_type=purchaseorder&model_id=${order.pk}&ordering=-upload_date`
    const listed = (await send('GET', `${list}&limit=100&offset=0`)).body as { results: Json[] }
    assert.sameMembers(
      listed.results.map((row) => row.pk),
      [first.pk, second.pk],
    )
    const headers = { authorization: `Token ${FAKE_WRITER_TOKEN}` }
    const file = await fetch(`${fake.origin}${attachment}`, { headers })
    assert.strictEqual(await file.text(), 'zip bytes')

    await fake.deleteOrder(String(order.pk))
    assert.strictEqual((await send('GET', `/api/attachment/${String(first.pk)}/`)).status, 404)
  })

  test('stock names its order and supplier part as recorded, and outlives the order', async () => {
    const steps = stepsOf('sequence_stock_create_on_order')
    const order = await placedOrder([], false)
    const pks: Pks = new Map([['order:74', order.pk]])
    const links = ['purchase_order', 'supplier_part', 'SKU', 'MPN', 'quantity', 'purchase_price']
    const made: unknown[] = []
    for (const step of [steps[1]!, steps[2]!, steps[4]!]) {
      const reply = await replay(step, pks)
      assert.strictEqual(reply.status, 201, JSON.stringify(reply.body))
      const [item] = reply.body as Json[]
      const recorded = { ...(step.response.body as Json[])[0]!, purchase_order: order.pk } as Json
      for (const name of links) {
        assert.strictEqual(item![name], recorded[name], name)
      }
      made.push(item!.pk)
    }
    for (const step of [steps[3]!, steps[5]!]) {
      const reply = await replay(step, pks)
      assert.deepEqual(reply, { status: step.response.status, body: step.response.body })
    }
    const note = { title: 'Order notes', content: '<p>x</p>' }
    const noted = await send('POST', '/api/note/', {
      model_type: 'purchaseorder',
      model_id: order.pk,
      ...note,
    })
    const recordedNote = caseNamed('note_create_on_order').response.body as Json
    assert.include(noted.body as Json, { ...note, model_type: recordedNote.model_type })
    assert.lengthOf(await fake.notes('purchaseorder'), 1)

    await fake.deleteOrder(String(order.pk))
    const gone = stepsOf('sequence_order_deleted')
    pks.set('order:75', order.pk)
    for (const step of [gone[1]!, gone[2]!]) {
      const reply = await replay(step, pks)
      assert.deepEqual(reply, { status: step.response.status, body: step.response.body })
    }
    assert.isEmpty(await fake.notes('purchaseorder'))
    const kept = (await send('GET', `/api/stock/${String(made[0])}/`)).body as Json
    assert.include(kept, { purchase_order: null, supplier_part: PLAIN, SKU: 'OR-1' })
  })

  test('what nobody recorded is refused rather than guessed', async () => {
    const order = await placedOrder([], false)
    const line = { order: order.pk, part: PLAIN, quantity: 1, reference: 'x' }
    const flags = { merge_items: false, auto_pricing: false }
    const cases: [string, string, unknown?][] = [
      ['POST', '/api/order/po-line/', line],
      ['POST', '/api/order/po-line/', { ...line, ...flags, merge_items: true }],
      ['POST', '/api/order/po-line/', { ...line, ...flags, quantity: '1.123456' }],
      ['POST', '/api/order/po/', { supplier: SUPPLIER, reference: 'PO-1' }],
      ['POST', '/api/order/po/', { supplier: SUPPLIER, description: 'AT&copy 5' }],
      ['POST', `/api/order/po/${order.pk}/hold/`, {}],
      ['POST', `/api/order/po/${order.pk}/complete/`, { accept_incomplete: true }],
      ['GET', '/api/order/po/?limit=25'],
      ['GET', '/api/settings/global/PURCHASEORDER_MERGE_LINE_ITEMS/'],
    ]
    const placed = await placedOrder()
    const [item] = receipt(placed.lines[0]!).items
    // Every required field left out, and one InvenTree's page sends that the app doesn't.
    const whole: [string, Json, (body: Json) => unknown][] = [
      ['/api/order/po-line/', { ...line, ...flags }, (body) => body],
      [`/api/order/po/${placed.pk}/receive/`, item!, (body) => ({ items: [body] })],
    ]
    for (const [path, fields, wrap] of whole) {
      for (const name of Object.keys(fields)) {
        cases.push(['POST', path, wrap(without(fields, [name]))])
      }
      cases.push(['POST', path, wrap({ ...fields, notes: 'x' })])
    }
    for (const [method, path, body] of cases) {
      const reply = await send(method, path, body)
      assert.strictEqual(reply.status, 501, `${method} ${path} ${JSON.stringify(body)}`)
    }
  })
})
