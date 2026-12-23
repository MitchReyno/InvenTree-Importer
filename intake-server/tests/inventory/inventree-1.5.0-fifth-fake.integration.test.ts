import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, afterAll, beforeAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { isolatedDatabase } from '#test/support/database.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import {
  knownFault,
  LOST_REPLY_FAULTS,
  type FakeBehaviour,
} from '#test/fixtures/inventree-1.5.0-shared.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { manualFixture } from '#test/support/manual.ts'
import { caseNamed, sequenceNamed, type RecordedStep } from '#test/support/inventree-recordings.ts'

useSystemClock()

describe('inventree-1.5.0-fifth-fake', () => {
  // Replays this change's recordings (`tests/fixtures/inventree-1.5.0/`) against the owned fake in
  // its `/5` behaviour. PKs differ, so each replay maps the recorded records to the fake's.

  type Json = Record<string, unknown>
  type Reply = { status: number; body: unknown }
  /** Recorded PKs to the fake's. A recording names few records, so one map covers a replay. */
  type Pks = Record<number, number>

  /** Reply fields that name a record by PK. */
  const PK_FIELDS = new Set([
    'pk',
    'parent',
    'category',
    'template',
    'part',
    'manufacturer',
    'supplier',
    'model_id',
  ])
  /** Stock reply fields describing the Part and location records, which the fake doesn't hold. */
  const OMITTED_STOCK_KEYS = [
    'part_detail',
    'location_detail',
    'location_path',
    'supplier_part_detail',
  ]
  const NSN_TAG = 'nsn:5961-00-123-4567'
  const STOCK_BODY = { part: 13, quantity: '3', location: 10 }

  let db: Awaited<ReturnType<typeof isolatedDatabase>>
  let fake: Awaited<ReturnType<typeof inventoryFake>>

  function fifthFake(pool: typeof db.pool) {
    return inventoryFake(pool, 0, false, false, true, true, '127.0.0.1', 'inventree-1.5.0-fifth')
  }

  beforeAll(async () => {
    db = await isolatedDatabase({ migrate: false })
    fake = await fifthFake(db.pool)
  })

  afterAll(async () => {
    await fake?.close()
    await db?.dispose()
  })

  async function send(
    method: string,
    path: string,
    body?: unknown,
    token = FAKE_WRITER_TOKEN,
  ): Promise<Reply> {
    const response = await fetch(`${fake.origin}${path}`, {
      method,
      headers: { authorization: `Token ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  /** Runs one request under a fault, and expects its reply to be lost. */
  async function lost(fault: string, request: () => Promise<unknown>) {
    await fake.fault(fault)
    try {
      await expect(request()).rejects.toThrow()
    } finally {
      await fake.fault('none')
    }
  }

  async function sendAttachment(
    fields: { model_type: string; model_id: string; comment: string },
    filename: string,
    mediaType: string,
    file: Buffer,
  ): Promise<{ status: number; body: Json }> {
    const boundary = `bench-${randomUUID()}`
    const parts = Object.entries(fields).map(([name, value]) =>
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    )
    const response = await fetch(`${fake.origin}/api/attachment/`, {
      method: 'POST',
      headers: {
        authorization: `Token ${FAKE_WRITER_TOKEN}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      body: Buffer.concat([
        ...parts,
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="${filename}"\r\nContent-Type: ${mediaType}\r\n\r\n`,
        ),
        file,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    })
    return { status: response.status, body: (await response.json()) as Json }
  }

  function without(value: unknown, keys: string[]): Json {
    return Object.fromEntries(
      Object.entries(value as Json).filter(([name]) => !keys.includes(name)),
    )
  }

  function withPks(value: unknown, pks: Pks, key = ''): unknown {
    if (typeof value === 'number') {
      return PK_FIELDS.has(key) ? (pks[value] ?? value) : value
    }
    if (Array.isArray(value)) {
      return value.map((each) => withPks(each, pks))
    }
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([name, each]) => [name, withPks(each, pks, name)]),
      )
    }
    if (typeof value === 'string' && value.startsWith('http://inventree.test')) {
      return pathWithPks(value.replace('http://inventree.test', fake.origin), pks)
    }
    return value
  }

  function pathWithPks(path: string, pks: Pks) {
    return path
      .replace(/([?&](?:parent|part|manufacturer|supplier|model_id)=)(\d+)/g, (_all, name, pk) =>
        [name, pks[Number(pk)] ?? pk].join(''),
      )
      .replace(/\/(\d+)\//, (_all, pk) => `/${pks[Number(pk)] ?? pk}/`)
  }

  function sendRecorded(step: RecordedStep, pks: Pks = {}) {
    const { method, path, body } = step.request
    return send(method, pathWithPks(path, pks), withPks(body, pks))
  }

  /** Replays a create, adding the record it made to `pks`, and compares the whole reply. */
  async function replayCreate(name: string, pks: Pks) {
    const recorded = caseNamed(name)
    const reply = await sendRecorded(recorded, pks)
    if (recorded.response.status === 201) {
      pks[Number((recorded.response.body as Json).pk)] = Number((reply.body as Json).pk)
    }
    assert.deepEqual(
      reply,
      { status: recorded.response.status, body: withPks(recorded.response.body, pks) },
      name,
    )
  }

  /** Replays a list, comparing each row but the `omitted` fields, which no row may then have. */
  async function replayList(name: string, pks: Pks, omitted: string[] = []) {
    const recorded = caseNamed(name)
    const reply = await sendRecorded(recorded, pks)
    assert.strictEqual(reply.status, recorded.response.status, name)
    const expected = withPks(recorded.response.body, pks) as Json & { results: Json[] }
    const actual = reply.body as Json & { results: Json[] }
    for (const row of actual.results) {
      assert.deepEqual(
        omitted.filter((key) => key in row),
        [],
        name,
      )
    }
    const results = expected.results.map((row) => without(row, omitted))
    assert.deepEqual<Json>(actual, { ...expected, results }, name)
  }

  /** The fields a trimmed recording kept, read from a full reply. */
  function shown(reply: unknown, recorded: unknown): Json {
    const keys = Object.keys(recorded as Json).filter((key) => !OMITTED_STOCK_KEYS.includes(key))
    return Object.fromEntries(keys.map((key) => [key, (reply as Json)[key]]))
  }

  async function createItem(body: Json = {}) {
    const created = await send('POST', '/api/stock/', { ...STOCK_BODY, ...body })
    assert.strictEqual(created.status, 201, JSON.stringify(created.body))
    return Number((created.body as Json[])[0]!.pk)
  }

  async function tagsOf(item: number) {
    return ((await send('GET', `/api/stock/${item}/?tags=true`)).body as Json).tags
  }

  async function refuses(cases: readonly (readonly [string, string, unknown?])[]) {
    for (const [method, path, body] of cases) {
      const reply = await send(method, path, body)
      const label = `${method} ${path} ${JSON.stringify(body)}`
      assert.strictEqual(reply.status, 501, label)
      assert.ok((reply.body as Json).fake_unmodelled, label)
    }
  }

  /** A Part create as the app sends it. */
  async function createPart(body: Json = {}) {
    const part = {
      name: `Part ${randomUUID()}`,
      category: '81',
      tags: [],
      copy_category_parameters: false,
      ...body,
    }
    const created = await send('POST', '/api/part/?tags=true', part)
    assert.strictEqual(created.status, 201, JSON.stringify(created.body))
    return { ...part, pk: Number((created.body as Json).pk) }
  }

  test('category creates, refusals and lists replay the recordings', async () => {
    const pks: Pks = {}
    for (const name of [
      'category_create_top_level',
      'category_create_duplicate_top_level',
      'category_create_child',
      'category_create_duplicate_under_parent',
      'category_create_duplicate_other_case',
      'category_create_same_name_other_parent',
    ]) {
      await replayCreate(name, pks)
    }
    // The recorded tree had one more category under 122, which `subcategories` counts.
    const nested = await send('POST', '/api/part/category/', { name: 'nested', parent: pks[122] })
    assert.strictEqual(nested.status, 201)
    for (const name of [
      'category_list_for_parent',
      'category_list_for_parent_by_name',
      'category_list_for_parent_by_name_other_case',
      'category_list_for_parent_by_name_prefix',
      'category_list_top_level_by_name',
    ]) {
      await replayList(name, pks, ['part_count'])
    }
    const read = await send('GET', `/api/part/category/${pks[122]}/`)
    assert.strictEqual((read.body as Json).parent, pks[121])
  })

  test('template creates, refusals, lists and links replay the recordings', async () => {
    const pks: Pks = {}
    for (const name of [
      'template_create_plain',
      'template_create_units',
      'template_create_choices',
      'template_create_checkbox',
      'template_create_duplicate_name',
      'template_create_duplicate_name_other_case',
      'template_create_units_invalid',
      'template_create_checkbox_with_units',
    ]) {
      await replayCreate(name, pks)
    }
    for (const name of [
      'template_list_by_name',
      'template_list_by_name_other_case',
      'template_list_by_name_prefix',
      'template_search_other_case',
    ]) {
      await replayList(name, pks)
    }
    await fake.seedMatch({
      categories: [
        { pk: 3121, name: 'bi043-recording-073aef' },
        { pk: 3122, name: 'bi043-recording-073aef-memory', parent: 3121 },
      ],
    })
    Object.assign(pks, { 121: 3121, 122: 3122 })
    await replayCreate('category_parameter_create', pks)
    await replayCreate('category_parameter_create_duplicate', pks)
    const link = caseNamed('category_parameter_create').response.body as Json
    const read = await send('GET', `/api/part/category/parameters/${pks[Number(link.pk)]}/`)
    assert.deepEqual(read, { status: 200, body: withPks(link, pks) })
    const listed = await send('GET', '/api/part/category/parameters/?category=3122&limit=100')
    assert.deepEqual((listed.body as { results: Json[] }).results, [
      { pk: pks[2], category: 3122, template: pks[165], default_value: '' },
    ])
    const template = await send('GET', `/api/parameter/template/${pks[165]}/`)
    assert.deepEqual(
      template.body,
      withPks(caseNamed('template_create_units').response.body, pks) as Json,
    )
  })

  test('manufacturer creates, name clashes and company lists replay the recordings', async () => {
    const pks: Pks = { 11: 3011 }
    await fake.seedCatalogue({
      companies: [
        {
          pk: 3011,
          name: 'bi043-recording-1566a1-dual',
          is_manufacturer: false,
          is_supplier: true,
        },
      ],
    })
    for (const name of [
      'manufacturer_create',
      'manufacturer_create_duplicate_name',
      'manufacturer_create_duplicate_name_other_case',
      'manufacturer_create_clashes_with_supplier',
    ]) {
      await replayCreate(name, pks)
    }
    for (const name of [
      'company_list_by_name',
      'company_list_by_name_same_case',
      'company_list_by_name_other_case',
      'company_list_by_name_prefix',
      'company_list_manufacturer_by_name_supplier_only',
    ]) {
      await replayList(name, pks, ['parts_supplied', 'parts_manufactured'])
    }
    const read = await send('GET', `/api/company/${pks[7]}/`)
    assert.deepEqual(
      read.body,
      withPks(caseNamed('manufacturer_create').response.body, pks) as Json,
    )
  })

  test('a supplier create and a manufacturer create refuse each other’s name', async () => {
    const refusal = caseNamed('manufacturer_create_duplicate_name').response
    const supplier = { name: 'Shared Name', description: '', is_supplier: true }
    const manufacturer = { name: 'Shared Name', is_manufacturer: true, is_supplier: false }
    const created = await send('POST', '/api/company/', { ...supplier, is_manufacturer: false })
    assert.strictEqual(created.status, 201)
    assert.deepEqual(await send('POST', '/api/company/', manufacturer), refusal)
    const listed = await send('GET', '/api/company/?name=Shared%20Name&ordering=name&limit=100')
    const rows = (listed.body as { results: Json[] }).results
    assert.deepEqual(
      rows.map((row) => [row.pk, row.is_supplier, row.is_manufacturer]),
      [[Number((created.body as Json).pk), true, false]],
    )
    const other = { ...manufacturer, name: 'Other Shared' }
    assert.strictEqual((await send('POST', '/api/company/', other)).status, 201)
    const late = { ...supplier, name: 'Other Shared', is_manufacturer: false }
    assert.deepEqual(await send('POST', '/api/company/', late), refusal)
  })

  test('stock creates store each recorded detail, and refuse what InvenTree refused', async () => {
    for (const name of [
      'sequence_stock_create_details',
      'sequence_stock_status_codes',
      'sequence_stock_price_without_currency',
    ]) {
      const steps = sequenceNamed(name).steps
      for (let index = 0; index < steps.length; index += 2) {
        const create = steps[index]!
        const read = steps[index + 1]!
        const recordedRow = (create.response.body as Json[])[0]!
        const created = await sendRecorded(create)
        assert.strictEqual(created.status, create.response.status, name)
        const row = (created.body as Json[])[0]!
        const pks = { [Number(recordedRow.pk)]: Number(row.pk) }
        assert.deepEqual(shown(row, recordedRow), shown(withPks(recordedRow, pks), recordedRow))
        const stored = (await sendRecorded(read, pks)).body
        assert.deepEqual(
          shown(stored, read.response.body),
          shown(withPks(read.response.body, pks), read.response.body),
          name,
        )
      }
    }
    const variable = ['pk', 'creation_date', 'updated', ...OMITTED_STOCK_KEYS]
    for (const name of ['stock_create_price_too_precise', 'stock_create_status_invalid']) {
      const recorded = caseNamed(name)
      const reply = await sendRecorded(recorded)
      assert.strictEqual(reply.status, 201, name)
      const row = (reply.body as Json[])[0]!
      assert.deepEqual(
        without(row, variable),
        without((recorded.response.body as Json[])[0], variable),
        name,
      )
      if (name === 'stock_create_price_too_precise') {
        assert.deepEqual(
          without((await send('GET', `/api/stock/${String(row.pk)}/`)).body, variable),
          without(caseNamed('stock_read_rounded_price').response.body, variable),
        )
      }
    }
    const before = (await fake.items()).length
    for (const name of [
      'stock_create_packaging_too_long',
      'stock_create_batch_too_long',
      'stock_create_currency_unsupported',
    ]) {
      const recorded = caseNamed(name)
      assert.deepEqual(await sendRecorded(recorded), recorded.response, name)
    }
    assert.strictEqual((await fake.items()).length, before)
  })

  test('a price is rounded to six places, and an exact half is refused', async () => {
    const priceOf = async (purchase_price: string) => {
      const item = await createItem({ purchase_price })
      const row = (await send('GET', `/api/stock/${item}/`)).body as Json
      assert.strictEqual(row.purchase_price_currency, 'USD')
      return row.purchase_price
    }
    assert.strictEqual(await priceOf('0.1234564'), 0.123456)
    assert.strictEqual(await priceOf('0.12345651'), 0.123457)
    assert.strictEqual(await priceOf('9.9999999'), 10)
    assert.strictEqual(await priceOf('12.50'), 12.5)
    assert.strictEqual(await priceOf('0'), 0)
    assert.strictEqual(await priceOf('0.00'), 0)
    await refuses([['POST', '/api/stock/', { ...STOCK_BODY, purchase_price: '0.1234565' }]])
  })

  test('a stock detail PATCH replays the recording, and a barcode reply shows the details', async () => {
    const steps = sequenceNamed('sequence_stock_patch_details').steps
    const item = await createItem()
    const recordedPk = Number((steps[0]!.response.body as Json).pk)
    for (const step of steps) {
      const reply = await sendRecorded(step, { [recordedPk]: item })
      assert.strictEqual(reply.status, step.response.status)
      assert.deepEqual(
        shown(reply.body, step.response.body),
        shown(withPks(step.response.body, { [recordedPk]: item }), step.response.body),
      )
    }
    const barcode = `bi1:${randomUUID()}:details`
    await send('POST', '/api/barcode/link/', { barcode, stockitem: item })
    const scanned = (await send('POST', '/api/barcode/', { barcode })).body as {
      stockitem: { instance: Json }
    }
    assert.strictEqual(scanned.stockitem.instance.batch, '9001')
    assert.strictEqual(scanned.stockitem.instance.status, 55)
  })

  test('stock tag creates, patches and reads replay the recordings', async () => {
    const writes = sequenceNamed('sequence_stock_tag_writes').steps
    const pks: Pks = {}
    for (const step of writes) {
      const recordedPk = Number(
        ((Array.isArray(step.response.body) ? step.response.body[0] : step.response.body) as Json)
          .pk,
      )
      if (step.request.method === 'PATCH') {
        pks[recordedPk] = await createItem()
      }
      const reply = await sendRecorded(step, pks)
      assert.strictEqual(reply.status, step.response.status)
      const row = (Array.isArray(reply.body) ? reply.body[0] : reply.body) as Json
      if (step.request.method === 'POST') {
        pks[recordedPk] = Number(row.pk)
      }
      const expected = withPks(step.response.body, pks)
      const expectedRow = (Array.isArray(expected) ? expected[0] : expected) as Json
      assert.deepEqual(shown(row, expectedRow), expectedRow)
    }
    const items: Pks = { 38: await createItem(), 39: await createItem() }
    for (const step of sequenceNamed('sequence_stock_tags_replace').steps) {
      const reply = await sendRecorded(step, items)
      const expected = withPks(step.response.body, items) as Json
      assert.deepEqual(
        { status: reply.status, body: shown(reply.body, expected) },
        { status: step.response.status, body: expected },
      )
    }
  })

  test('a stock tag keeps the spelling another record holds', async () => {
    await fake.holdTag('held-Spelling')
    const item = await createItem()
    await send('PATCH', `/api/stock/${item}/?tags=true`, { tags: ['HELD-SPELLING'] })
    assert.deepEqual(await tagsOf(item), ['held-Spelling'])
    const missing = await send('PATCH', '/api/stock/99999/?tags=true', { tags: ['a'] })
    assert.deepEqual(missing, caseNamed('stock_read_deleted').response)
  })

  test('a parameter PATCH replays the recording', async () => {
    await fake.seedMatch({
      parameters: [{ pk: 3003, model_type: 'part', model_id: 13, template: 3164, data: '5%' }],
    })
    await fake.seedCatalogue({ templates: [{ pk: 3164, name: 'Tolerance 3164' }] })
    const pks = { 3: 3003, 164: 3164 }
    for (const step of sequenceNamed('sequence_parameter_update').steps) {
      const reply = await sendRecorded(step, pks)
      assert.strictEqual(reply.status, step.response.status)
      // Both are recorded, but the fake can't work them out for other values and users.
      assert.deepEqual(
        reply.body,
        without(withPks(step.response.body, pks), ['data_numeric', 'updated_by']),
      )
    }
  })

  test('manufacturer and supplier parts created on a Part are listed, paged as recorded', async () => {
    const part = 3113
    const pks: Pks = { 13: part, 7: 3107, 9: 3109, 10: 3110 }
    const names = { 3107: 'Listed maker', 3109: 'Listed supplier' }
    await fake.seedCatalogue({
      companies: [
        { pk: 3107, name: names[3107], is_manufacturer: true, is_supplier: false },
        { pk: 3109, name: names[3109], is_manufacturer: false, is_supplier: true },
      ],
    })
    await fake.seedMatch({ parts: [{ pk: part, name: 'bi043-recording-073aef-part', ipn: '' }] })
    const created: number[] = []
    // Created out of order, so the list has to sort them.
    for (const [path, body] of [
      [
        '/api/company/part/manufacturer/',
        { manufacturer: 3107, MPN: 'bi043-recording-073aef-MPN-2' },
      ],
      [
        '/api/company/part/manufacturer/',
        { manufacturer: 3107, MPN: 'bi043-recording-073aef-MPN-1' },
      ],
      ['/api/company/part/', { supplier: 3109, SKU: 'bi043-recording-073aef-SKU-2' }],
      ['/api/company/part/', { supplier: 3109, SKU: 'bi043-recording-073aef-SKU-1' }],
    ] as const) {
      const reply = await send('POST', path, { ...body, part })
      assert.strictEqual(reply.status, 201)
      created.push(Number((reply.body as Json).pk))
    }
    for (const [name, rows, company] of [
      ['manufacturer_part_list_for_part_paged', [created[1]!], 3107],
      ['manufacturer_part_list_for_part_and_manufacturer', [created[1]!, created[0]!], 3107],
      ['supplier_part_list_for_part_paged', [created[3]!], 3109],
      ['supplier_part_list_for_part_and_supplier_empty', [], 3109],
    ] as const) {
      const recorded = caseNamed(name)
      const reply = await sendRecorded(recorded, pks)
      const expected = withPks(recorded.response.body, pks) as Json & { results: Json[] }
      const actual = reply.body as Json & { results: Json[] }
      assert.strictEqual(actual.count, expected.count, name)
      assert.strictEqual(actual.next, expected.next, name)
      assert.strictEqual(actual.previous, expected.previous, name)
      assert.deepEqual(
        actual.results.map((row) => row.pk),
        [...rows],
        name,
      )
      for (const [index, row] of actual.results.entries()) {
        const recordedRow = expected.results[index]!
        const code = 'MPN' in row ? 'MPN' : 'SKU'
        const role = 'MPN' in row ? 'manufacturer' : 'supplier'
        assert.deepEqual(
          [row.part, row[role], row[code]],
          [recordedRow.part, recordedRow[role], recordedRow[code]],
        )
        assert.deepEqual(row[`${role}_detail`], { pk: company, name: names[company] })
        const detail = row.part_detail as Json
        assert.deepEqual(detail, shownFields(detail, recordedRow.part_detail as Json))
      }
    }
    const second = await send(
      'GET',
      `/api/company/part/manufacturer/?part=${part}&ordering=MPN&limit=1&offset=1`,
    )
    const page = second.body as { next: string | null; previous: string; results: Json[] }
    assert.strictEqual(page.next, null)
    assert.strictEqual(
      page.previous,
      `${fake.origin}/api/company/part/manufacturer/?limit=1&ordering=MPN&part=${part}`,
    )
    assert.strictEqual(page.results[0]!.pk, created[0])
  })

  /** The recorded values of the fields a reply has, so a subset is compared field by field. */
  function shownFields(actual: Json, recorded: Json): Json {
    return Object.fromEntries(Object.keys(actual).map((key) => [key, recorded[key]]))
  }

  test('attachments go on the recorded models, are listed and download as uploaded', async () => {
    await fake.seedMatch({
      manufacturerParts: [
        { pk: 3207, part: 13, mpn: 'ATT-1', manufacturer: 7, manufacturer_name: 'Attached' },
      ],
      supplierParts: [{ pk: 3208, part: 13, sku: 'ATT-1', supplier: 9, supplier_name: 'Attached' }],
    })
    await fake.seedCatalogue({
      companies: [{ pk: 3209, name: 'Archived', is_manufacturer: false, is_supplier: true }],
    })
    const variable = ['pk', 'model_id', 'attachment', 'upload_date', 'file_size']
    for (const [name, modelId, mediaType] of [
      ['manufacturer_part_attachment_upload', 3207, 'application/pdf'],
      ['supplier_part_attachment_upload', 3208, 'application/json'],
      ['company_attachment_upload', 3209, 'application/zip'],
      ['part_attachment_upload_provenance', 13, 'application/json'],
    ] as const) {
      const recorded = caseNamed(name).response.body as Json
      const file = Buffer.from(`file for ${name}`)
      const modelType = String(recorded.model_type)
      const filename = String(recorded.filename)
      const uploaded = await sendAttachment(
        { model_type: modelType, model_id: String(modelId), comment: String(recorded.comment) },
        filename,
        mediaType,
        file,
      )
      assert.strictEqual(uploaded.status, 201, name)
      assert.deepEqual(without(uploaded.body, variable), without(recorded, variable), name)
      const path = `/media/attachments/${modelType}/${modelId}/${filename}`
      assert.strictEqual(uploaded.body.attachment, path)
      assert.strictEqual(uploaded.body.file_size, file.length)
      const download = await fetch(`${fake.origin}${path}`, {
        headers: { authorization: `Token ${FAKE_WRITER_TOKEN}` },
      })
      assert.strictEqual(download.headers.get('content-type'), mediaType)
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), file)
      const read = await send('GET', `/api/attachment/${String(uploaded.body.pk)}/`)
      assert.strictEqual((read.body as Json).model_type, modelType)
      if (name === 'manufacturer_part_attachment_upload') {
        const list = caseNamed('manufacturer_part_attachment_list')
        const listed = (await sendRecorded(list, { 7: 3207 })).body as Json & { results: Json[] }
        assert.strictEqual(listed.count, 1)
        const listedVariable = ['pk', 'model_id', 'attachment', 'upload_date']
        const recordedRow = (list.response.body as { results: Json[] }).results[0]!
        assert.deepEqual(
          without(listed.results[0], listedVariable),
          without(shownFields(listed.results[0]!, recordedRow), listedVariable),
        )
        assert.strictEqual(listed.results[0]!.pk, uploaded.body.pk)
        assert.strictEqual(listed.results[0]!.attachment, path)
      }
    }
    for (const name of ['category_attachment_refused', 'location_attachment_refused']) {
      const { response } = caseNamed(name)
      const [refusal] = (response.body as { model_type: string[] }).model_type
      const modelType = /^"([a-z]+)"/.exec(refusal!)![1]!
      assert.deepEqual<Reply>(
        await sendAttachment(
          { model_type: modelType, model_id: '10', comment: 'Datasheet' },
          'datasheet.pdf',
          'application/pdf',
          Buffer.from('pdf'),
        ),
        response,
        name,
      )
    }
  })

  test('a stock item’s attachments are listed as recorded', async () => {
    const item = await createItem()
    const uploaded = await sendAttachment(
      {
        model_type: 'stockitem',
        model_id: String(item),
        comment: 'Bench Intake artifact recording',
      },
      'evidence.png',
      'image/png',
      Buffer.from('png'),
    )
    const recorded = caseNamed('stock_attachment_list')
    const listed = (await sendRecorded(recorded, { 5: item })).body as { results: Json[] }
    const [row] = listed.results
    assert.strictEqual(listed.results.length, 1)
    assert.strictEqual(row!.attachment, `/media/attachments/stockitem/${item}/evidence.png`)
    const variable = ['pk', 'model_id', 'attachment', 'upload_date']
    const recordedRow = (recorded.response.body as { results: Json[] }).results[0]!
    assert.deepEqual(without(row, variable), without(shownFields(row!, recordedRow), variable))
    assert.strictEqual(row!.pk, uploaded.body.pk)
    await refuses([
      ['GET', '/api/attachment/?model_type=supplierpart&model_id=7&limit=100'],
      ['GET', '/api/attachment/?model_type=company&model_id=9&limit=100'],
    ])
  })

  test('an attachment the recordings do not cover is refused', async () => {
    await fake.seedMatch({
      manufacturerParts: [
        { pk: 3307, part: 13, mpn: 'ATT-2', manufacturer: 7, manufacturer_name: 'Refused' },
      ],
      attachments: [
        {
          pk: 3308,
          model_type: 'manufacturerpart',
          model_id: 3307,
          attachment: '/media/attachments/manufacturerpart/3307/seeded.pdf',
        },
        {
          pk: 3309,
          model_type: 'part',
          model_id: 3310,
          attachment: '/media/attachments/part/3310/seeded.pdf',
        },
      ],
    })
    const attach = (
      modelType: string,
      modelId: string,
      filename: string,
      file = 'x',
      comment = 'Datasheet',
    ) =>
      sendAttachment(
        { model_type: modelType, model_id: modelId, comment },
        filename,
        'application/pdf',
        Buffer.from(file),
      )
    assert.strictEqual((await attach('manufacturerpart', '3307', 'datasheet.pdf')).status, 201)
    // The seeded name is free on another record, and a comment may be 250 characters.
    const longest = 'c'.repeat(250)
    assert.strictEqual((await attach('part', '3311', 'seeded.pdf', 'x', longest)).status, 201)
    for (const [modelType, modelId, filename, file, comment] of [
      ['manufacturerpart', '3307', 'datasheet.pdf'],
      ['manufacturerpart', '3307', 'seeded.pdf'],
      ['part', '3310', 'seeded.pdf'],
      ['part', '3310', 'comment.pdf', 'x', 'c'.repeat(251)],
      ['part', '3310', 'comment.pdf', 'x', ''],
      ['part', '0', 'other.pdf'],
      ['part', 'x', 'other.pdf'],
      ['part', '2147483648', 'other.pdf'],
      ['manufacturerpart', '3307', 'empty.pdf', ''],
      ['manufacturerpart', '3307', 'spaced name.pdf'],
      ['manufacturerpart', '99999', 'other.pdf'],
      ['supplierpart', '99999', 'other.pdf'],
      ['company', '99999', 'other.pdf'],
      ['build', '1', 'other.pdf'],
      ['partcategory', '1', 'empty.pdf', ''],
      ['partcategory', '1', 'large.pdf', 'x'.repeat(10 * 1024 * 1024 + 1)],
    ] as const) {
      const reply = await attach(modelType, modelId, filename, file, comment)
      assert.strictEqual(reply.status, 501, `${modelType} ${modelId} ${filename}`)
      assert.ok(reply.body.fake_unmodelled)
    }
  })

  test('catalogue requests the recordings do not cover get 501 fake_unmodelled', async () => {
    await fake.seedMatch({ categories: [{ pk: 3401, name: 'Refusals' }] })
    await fake.seedCatalogue({
      templates: [
        { pk: 3402, name: 'Refusals template' },
        { pk: 3404, name: 'Supply voltage' },
        { pk: 3405, name: 'Voltage supply' },
      ],
      companies: [{ pk: 3403, name: 'Refusals', is_manufacturer: true, is_supplier: false }],
    })
    // Valid controls: the same requests with one thing right.
    const category = await send('POST', '/api/part/category/', { name: 'Fine', parent: 3401 })
    assert.strictEqual(category.status, 201)
    const template = await send('POST', '/api/parameter/template/', { name: 'Fine' })
    assert.strictEqual(template.status, 201)
    await refuses([
      ['POST', '/api/part/category/', { name: 'Child', parent: 99999 }],
      ['POST', '/api/part/category/', { name: 'Child', parent: 3401, description: 'x' }],
      ['POST', '/api/part/category/', { name: ' padded', parent: 3401 }],
      ['POST', '/api/part/category/', { name: 'a/b', parent: 3401 }],
      ['POST', '/api/part/category/', { name: 'x'.repeat(101), parent: 3401 }],
      // The name an unseeded category's detail read answers with.
      ['POST', '/api/part/category/', { name: 'Resistors' }],
      ['GET', '/api/part/category/?limit=100'],
      ['GET', '/api/part/category/?parent=3401&limit=100'],
      ['GET', '/api/part/category/?parent=99999&ordering=name&limit=100'],
      ['GET', '/api/part/category/?parent=3401&ordering=name'],
      ['GET', '/api/part/category/?search=Fine&limit=100'],
      ['GET', '/api/part/category/14999/'],
      ['POST', '/api/parameter/template/', { name: 'Volts', units: 'V' }],
      ['POST', '/api/parameter/template/', { name: 'Both', units: 'ohm', choices: 'a, b' }],
      ['POST', '/api/parameter/template/', { name: 'Fine', units: 'bogons' }],
      ['POST', '/api/parameter/template/', { name: 'Resistance' }],
      // A search that would also match inside a longer name.
      ['GET', '/api/parameter/template/?search=Refusals&limit=100'],
      ['GET', '/api/parameter/template/?search=supply%20voltage&limit=100'],
      ['GET', '/api/parameter/template/?limit=100'],
      ['POST', '/api/part/category/parameters/', { category: 99999, template: 3402 }],
      ['POST', '/api/part/category/parameters/', { category: 3401, template: 99999 }],
      ['POST', '/api/part/category/parameters/', { category: 3401, template: 3402, x: 1 }],
      ['POST', '/api/company/', { name: 'Both', is_manufacturer: true, is_supplier: true }],
      ['GET', '/api/company/?limit=100&ordering=name'],
      ['GET', '/api/company/?name=Refusals&is_supplier=true&limit=100'],
      ['GET', '/api/company/part/manufacturer/99999/'],
      ['GET', '/api/build/'],
    ])
    const reader = await send('POST', '/api/part/category/', { name: 'Read' }, FAKE_READER_TOKEN)
    assert.strictEqual(reader.status, 501)
  })

  test('stock and parameter requests the recordings do not cover get 501', async () => {
    const item = await createItem()
    const patchAll = sequenceNamed('sequence_stock_patch_details').steps[1]!.request.body as Json
    await fake.holdTag('only-Held')
    await fake.seedCatalogue({
      templates: [{ pk: 3501, name: 'Grade 3501', choices: 'Commercial, Military' }],
    })
    await fake.seedMatch({
      parameters: [
        { pk: 3502, model_type: 'part', model_id: 13, template: 3501, data: 'Military' },
      ],
    })
    const create = (body: Json) => ['POST', '/api/stock/', { ...STOCK_BODY, ...body }] as const
    const patch = (body: Json, query = '?tags=true') =>
      ['PATCH', `/api/stock/${item}/${query}`, body] as const
    await refuses([
      create({ status: 60 }),
      create({ status: '10' }),
      create({ status: 0 }),
      create({ purchase_price: 1.5 }),
      create({ purchase_price: '-1' }),
      create({ purchase_price_currency: 'AUD' }),
      create({ purchase_price: '1', purchase_price_currency: 'aud' }),
      create({ purchase_price: '1', purchase_price_currency: null }),
      create({ notes: 'n'.repeat(50_001) }),
      create({ batch: 'two\nlines' }),
      create({ quantity: '0' }),
      create({ quantity: '1.000001' }),
      create({ tags: ['a', 'A'] }),
      create({ location: 12999 }),
      create({ batch: '' }),
      create({ packaging: ' padded' }),
      create({ notes: '<b>bold</b>' }),
      create({ batch: 'B'.repeat(101), packaging: 'P'.repeat(51) }),
      create({ expiry_date: '2027-01-01' }),
      patch({ tags: ['a', 'A'] }),
      patch({ tags: ['a,b'] }),
      patch({ tags: [''] }),
      patch({ tags: 'a' }),
      patch({ tags: ['a'], batch: 'B' }),
      patch({ batch: 'B' }, ''),
      patch({ ...patchAll, status: 51 }, ''),
      patch({ ...patchAll, purchase_price: '0.1234567' }, ''),
      patch({ ...patchAll, notes: 'n'.repeat(50_001) }, ''),
      patch({ ...patchAll, purchase_price_currency: null }, ''),
      patch(patchAll),

      ['PATCH', '/api/parameter/3502/', { data: 'Industrial' }],
      ['PATCH', '/api/parameter/3502/', { data: 'Military', template: 1 }],
      ['PATCH', '/api/parameter/3502/', { data: '' }],
    ])
    // A Part's tag shares the server's tag names, but only stock tags were recorded.
    await createPart({ tags: ['Part-Tag'] })
    await refuses([patch({ tags: ['PART-TAG'] })])
    assert.deepEqual(await tagsOf(item), [])
    assert.strictEqual(
      (await send('PATCH', '/api/parameter/3502/', { data: 'Commercial' })).status,
      200,
    )
  })

  test('a repeated manufacturer or supplier part is refused rather than guessed', async () => {
    await fake.seedMatch({ parts: [{ pk: 3550, name: 'Twinned' }] })
    await fake.seedCatalogue({
      companies: [{ pk: 3551, name: 'Twinned', is_manufacturer: true, is_supplier: true }],
    })
    const body = { part: 3550, manufacturer: 3551, MPN: `TWIN-${randomUUID()}` }
    assert.strictEqual((await send('POST', '/api/company/part/manufacturer/', body)).status, 201)
    const sku = { part: 3550, supplier: 3551, SKU: `TWIN-${randomUUID()}` }
    assert.strictEqual((await send('POST', '/api/company/part/', sku)).status, 201)
    await refuses([
      ['POST', '/api/company/part/manufacturer/', body],
      ['POST', '/api/company/part/', sku],
    ])
  })

  interface LostCase {
    write: () => Promise<Reply>
    /** What the fake then holds that the write made. */
    stored: () => Promise<unknown>
    held: unknown
    /** A request on the same route that stores nothing, and the status it gets. */
    refused: () => Promise<Reply>
    refusal: number
  }

  /** One case for each fault that stores a write and loses its reply. */
  async function lostCases(): Promise<Record<(typeof LOST_REPLY_FAULTS)[number], LostCase>> {
    await fake.seedMatch({
      parts: [{ pk: 3700, name: 'Lost Part' }],
      categories: [
        { pk: 3701, name: 'Lost parent' },
        { pk: 3702, name: 'Held', parent: 3701 },
      ],
      categoryParameters: [{ pk: 3703, category: 3701, template: 3705 }],
      parameters: [{ pk: 3706, model_type: 'part', model_id: 3700, template: 3704, data: 'old' }],
      manufacturerParts: [
        { pk: 3707, part: 3700, mpn: 'M', manufacturer: 3708, manufacturer_name: 'Held maker' },
      ],
      supplierParts: [
        { pk: 3709, part: 3700, sku: 'S', supplier: 3710, supplier_name: 'Held supplier' },
      ],
    })
    await fake.seedCatalogue({
      templates: [
        { pk: 3704, name: 'Lost linked' },
        { pk: 3705, name: 'Held linked' },
      ],
      companies: [
        { pk: 3708, name: 'Held maker', is_manufacturer: true, is_supplier: false },
        { pk: 3710, name: 'Held supplier', is_manufacturer: false, is_supplier: true },
      ],
    })
    const item = await createItem()
    const count = async (path: string) => ((await send('GET', path)).body as Json).count
    const create = (path: string, list: string, body: Json, refused: Json, refusal: number) => ({
      write: () => send('POST', path, body),
      stored: () => count(`${list}&limit=100`),
      held: 1,
      refused: () => send('POST', path, refused),
      refusal,
    })
    const attachment = (model_type: string, pk: number): LostCase => {
      const upload = (id: number, filename: string) =>
        sendAttachment(
          { model_type, model_id: String(id), comment: 'Datasheet' },
          filename,
          'application/pdf',
          Buffer.from('x'),
        )
      return {
        write: () => upload(pk, 'lost.pdf'),
        stored: async () => {
          const rows = await db.pool.query(
            'SELECT filename FROM fake_part_attachment WHERE model_type = $1 AND part = $2',
            [model_type, String(pk)],
          )
          return rows.rows.map((row) => row.filename)
        },
        held: ['lost.pdf'],
        refused: () => upload(2147483648, 'refused.pdf'),
        refusal: 501,
      }
    }
    const categories = '/api/part/category/'
    const templates = '/api/parameter/template/'
    const links = '/api/part/category/parameters/'
    const makers = '/api/company/part/manufacturer/'
    const suppliers = '/api/company/part/'
    const manufacturer = { is_manufacturer: true, is_supplier: false }
    return {
      category_create_lost: create(
        categories,
        `${categories}?parent=3701&name=Lost`,
        { name: 'Lost', parent: 3701 },
        { name: 'Held', parent: 3701 },
        400,
      ),
      template_create_lost: create(
        templates,
        `${templates}?name=Lost%20template`,
        { name: 'Lost template' },
        { name: 'Held linked' },
        400,
      ),
      category_link_lost: {
        ...create(
          links,
          `${links}?category=3702`,
          { category: 3702, template: 3704 },
          { category: 3701, template: 3705 },
          400,
        ),
        // The list also holds the parent category's own link.
        held: 2,
      },
      manufacturer_create_lost: create(
        '/api/company/',
        '/api/company/?name=Lost%20maker',
        { name: 'Lost maker', ...manufacturer },
        { name: 'Held supplier', ...manufacturer },
        400,
      ),
      manufacturer_part_create_lost: create(
        makers,
        `${makers}?MPN=LOST-M`,
        { part: 3700, manufacturer: 3708, MPN: 'LOST-M' },
        { part: 3700, manufacturer: 3710, MPN: 'LOST-M' },
        501,
      ),
      supplier_part_create_lost: create(
        suppliers,
        `${suppliers}?SKU=LOST-S`,
        { part: 3700, supplier: 3710, SKU: 'LOST-S' },
        { part: 3700, supplier: 3708, SKU: 'LOST-S' },
        501,
      ),
      parameter_update_lost: {
        write: () => send('PATCH', '/api/parameter/3706/', { data: 'new' }),
        stored: async () => ((await send('GET', '/api/parameter/3706/')).body as Json).data,
        held: 'new',
        refused: () => send('PATCH', '/api/parameter/99999/', { data: 'new' }),
        refusal: 404,
      },
      stock_tags_lost: {
        write: () => send('PATCH', `/api/stock/${item}/?tags=true`, { tags: ['lost-tag'] }),
        stored: () => tagsOf(item),
        held: ['lost-tag'],
        refused: () => send('PATCH', '/api/stock/99999/?tags=true', { tags: ['lost-tag'] }),
        refusal: 404,
      },
      attachment_drop_part: attachment('part', 3700),
      attachment_drop_stockitem: attachment('stockitem', item),
      attachment_drop_manufacturerpart: attachment('manufacturerpart', 3707),
      attachment_drop_supplierpart: attachment('supplierpart', 3709),
      attachment_drop_company: attachment('company', 3710),
    }
  }

  test('faults: a lost reply follows a stored write, and never a refused one', async () => {
    const cases = await lostCases()
    for (const fault of LOST_REPLY_FAULTS) {
      const { write, stored, held, refused, refusal } = cases[fault]
      const answered = await refused()
      assert.strictEqual(answered.status, refusal, fault)
      await fake.fault(fault)
      assert.deepEqual(await refused(), answered, fault)
      await lost(fault, write)
      assert.deepEqual(await stored(), held, fault)
    }
    await fake.fault('stock_tags_deferred')
    assert.strictEqual((await cases.stock_tags_lost.refused()).status, 404)
    // A fault for one kind of record leaves another's upload alone, and `attachment_drop` doesn't.
    const upload = (filename: string) =>
      sendAttachment(
        { model_type: 'company', model_id: '3710', comment: 'Archive' },
        filename,
        'application/pdf',
        Buffer.from('x'),
      )
    await fake.fault('attachment_drop_part')
    assert.strictEqual((await upload('kept.pdf')).status, 201)
    await lost('attachment_drop', () => upload('dropped.pdf'))
  })

  test('faults: the earlier behaviours answer as without a fault only /5 has', async () => {
    for (const behaviour of ['owned-fake', 'inventree-1.5.0'] as const) {
      const other = await isolatedDatabase({ migrate: false })
      const earlier = await inventoryFake(
        other.pool,
        0,
        false,
        false,
        true,
        true,
        '127.0.0.1',
        behaviour,
      )
      const faults = [
        ...LOST_REPLY_FAULTS,
        'stock_tags_deferred',
        'stock_tags_partial',
        'parameter_changes_after_read',
      ]
      const headers = { authorization: `Token ${FAKE_WRITER_TOKEN}` }
      const boundary = `bench-${randomUUID()}`
      const upload = [
        ['model_type', 'part'],
        ['model_id', '13'],
        ['comment', 'Datasheet'],
      ].map(
        ([name, value]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      )
      const file = `--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="bench-a.pdf"\r\nContent-Type: application/pdf\r\n\r\nx\r\n--${boundary}--\r\n`
      try {
        await earlier.seedMatch({
          parameters: [
            { pk: 1, model_type: 'part', model_id: 13, template: 201, data: 'unchanged' },
          ],
        })
        for (const fault of faults) {
          await earlier.fault(fault)
          for (const [path, status, init] of [
            ['/api/parameter/1/', 200, { method: 'PATCH', body: '{"data":"unchanged"}' }],
            ['/api/company/part/manufacturer/', 201, { method: 'POST', body: '{"MPN":"M"}' }],
            ['/api/company/part/', 201, { method: 'POST', body: '{"SKU":"S"}' }],
            [
              '/api/company/',
              201,
              { method: 'POST', body: '{"name":"M","is_manufacturer":true,"is_supplier":false}' },
            ],
            ['/api/attachment/', 201, { method: 'POST', body: `${upload.join('')}${file}` }],
          ] as const) {
            const form = path === '/api/attachment/'
            const type = form ? `multipart/form-data; boundary=${boundary}` : 'application/json'
            const response = await fetch(`${earlier.origin}${path}`, {
              ...init,
              headers: { ...headers, 'content-type': type },
            })
            await response.body?.cancel()
            assert.strictEqual(response.status, status, `${behaviour} ${fault} ${path}`)
          }
          for (let read = 0; read < 2; read += 1) {
            const response = await fetch(`${earlier.origin}/api/parameter/1/`, { headers })
            assert.strictEqual(((await response.json()) as Json).data, 'unchanged', fault)
          }
        }
      } finally {
        await earlier.close()
        await other.dispose()
      }
    }
  })

  test('a fault both /4 and /5 have is not hidden from /4', () => {
    const behaviours: FakeBehaviour[] = ['owned-fake', 'inventree-1.5.0', 'inventree-1.5.0-fifth']
    for (const behaviour of behaviours) {
      assert.strictEqual(knownFault(behaviour, 'attachment_drop'), 'attachment_drop')
    }
  })

  test('writes the older handlers store are limited to recorded and app shapes', async () => {
    await fake.seedMatch({
      parts: [
        { pk: 3940, name: 'Checked' },
        { pk: 3941, name: 'Other checked' },
      ],
      manufacturerParts: [
        { pk: 3942, part: 3941, mpn: 'O', manufacturer: 3943, manufacturer_name: 'Checked maker' },
      ],
      parameters: [
        { pk: 3950, model_type: 'part', model_id: 3941, template: 3946, data: '1' },
        { pk: 3951, model_type: 'part', model_id: 3941, template: 99999, data: 'x' },
      ],
    })
    await fake.seedCatalogue({
      companies: [
        { pk: 3943, name: 'Checked maker', is_manufacturer: true, is_supplier: false },
        { pk: 3944, name: 'Checked supplier', is_manufacturer: false, is_supplier: true },
      ],
      templates: [
        { pk: 3945, name: 'Checked plain' },
        { pk: 3946, name: 'Checked ohms', units: 'ohm' },
        { pk: 3947, name: 'Checked flag', checkbox: true },
        { pk: 3948, name: 'Checked grade', choices: 'Commercial, Military' },
        { pk: 3949, name: 'Checked volts', units: 'V' },
      ],
    })
    const part = (body: Json) => {
      const sent = {
        name: 'New checked',
        category: '81',
        tags: [],
        copy_category_parameters: false,
        ...body,
      }
      return ['POST', '/api/part/', sent] as const
    }
    const maker = (body: Json) =>
      [
        'POST',
        '/api/company/part/manufacturer/',
        { part: 3940, manufacturer: 3943, MPN: 'M', ...body },
      ] as const
    const supplier = (body: Json) =>
      ['POST', '/api/company/part/', { part: 3940, supplier: 3944, SKU: 'S', ...body }] as const
    const parameter = (body: Json) =>
      [
        'POST',
        '/api/parameter/',
        { model_type: 'part', model_id: 3940, template: 3945, data: '5%', ...body },
      ] as const
    const company = (body: Json) => {
      const sent = { name: 'New checked', description: '', is_supplier: true, ...body }
      return ['POST', '/api/company/', { is_manufacturer: false, ...sent }] as const
    }
    const location = (body: Json) =>
      [
        'POST',
        '/api/stock/location/',
        { name: 'New checked', description: '', parent: null, ...body },
      ] as const
    const rows = async () => {
      const counted = await db.pool.query(
        `SELECT (SELECT count(*) FROM fake_part) + (SELECT count(*) FROM fake_supported)
              + (SELECT count(*) FROM fake_record) + (SELECT count(*) FROM fake_company) AS n`,
      )
      return Number(counted.rows[0].n)
    }
    const before = await rows()
    await refuses([
      part({ copy_category_parameters: true }),
      part({ keywords: 'x' }),
      part({ component: false }),
      part({ name: 'x'.repeat(101) }),
      part({ description: 'x'.repeat(251) }),
      part({ category: 14999 }),
      part({ tags: ['a', 'A'] }),
      part({ name: '\ud800' }),
      part({ name: 'CHECKED' }),
      ['POST', '/api/part/?tags=false', part({})[2]],
      ['POST', '/api/part/', []],
      maker({ MPN: 'x'.repeat(101) }),
      maker({ MPN: null }),
      maker({ manufacturer: 3944 }),
      maker({ manufacturer: 99999 }),
      maker({ part: 99999 }),
      maker({ link: 'https://example.invalid' }),
      ['POST', '/api/company/part/manufacturer/', { part: 3940, manufacturer: 3943 }],
      supplier({ SKU: 'x'.repeat(101) }),
      supplier({ supplier: 3943 }),
      supplier({ manufacturer_part: 3942 }),
      supplier({ manufacturer_part: null }),
      ['POST', '/api/company/part/', { part: 3940, supplier: 3944 }],
      parameter({ template: 99999 }),
      parameter({ data: '' }),
      parameter({ data: 'x'.repeat(501) }),
      parameter({ model_id: 2147483648 }),
      parameter({ model_type: 'company' }),
      parameter({ note: 'x' }),
      parameter({ template: 3946, data: '1 V' }),
      parameter({ template: 3946, data: '1 bananas' }),
      parameter({ template: 3947, data: 'true' }),
      parameter({ template: 3948, data: 'Industrial' }),
      parameter({ template: 3949, data: '1' }),
      // A second value for the template on one Part.
      parameter({ model_id: 3941, template: 3946, data: '2' }),
      ['PATCH', '/api/parameter/3950/', { data: '1 bananas' }],
      ['PATCH', '/api/parameter/3951/', { data: 'y' }],
      company({ is_supplier: false, is_manufacturer: true }),
      company({ email: 'x@example.invalid' }),
      company({ name: 'x'.repeat(101) }),
      company({ description: 'x'.repeat(501) }),
      company({ name: 'Company 5' }),
      ['POST', '/api/company/', { name: 'New checked', is_manufacturer: true }],
      location({ parent: 12999 }),
      location({ name: '' }),
      location({ structural: true }),
      ['PATCH', '/api/part/3940/', { image: 'x' }],
      ['POST', '/api/part/category/?tags=true', { name: 'Queried' }],
      ['POST', '/api/company/?tags=true', company({})[2]],
      [
        'POST',
        '/api/company/?tags=true',
        { name: 'Queried', is_manufacturer: true, is_supplier: false },
      ],
      ['PATCH', '/api/parameter/3950/?tags=true', { data: '2' }],
      ['PATCH', '/api/parameter/99999999999999999999/', { data: '2' }],
      ['PATCH', '/api/stock/99999999999999999999/', { tags: ['a'] }],
      ['GET', '/api/company/part/99999999999999999999/'],
    ])
    assert.strictEqual(await rows(), before)
    // Valid controls: the same requests with nothing wrong, up to each limit.
    for (const [method, path, body] of [
      part({ description: 'x'.repeat(250), tags: ['checked-tag'] }),
      maker({ MPN: 'x'.repeat(100) }),
      supplier({ SKU: 'x'.repeat(100) }),
      parameter({ data: 'x'.repeat(500) }),
      parameter({ template: 3946, data: '4.7' }),
      parameter({ template: 3947, data: 'True' }),
      parameter({ template: 3948, data: 'Military' }),
      company({ is_manufacturer: true }),
      location({}),
    ]) {
      const reply = await send(method, path, body)
      assert.strictEqual(reply.status, 201, `${path} ${JSON.stringify(reply.body)}`)
    }
    const linked = await send('POST', '/api/company/part/manufacturer/', maker({ MPN: 'L' })[2])
    const pk = (linked.body as Json).pk
    const reply = await send('POST', '/api/company/part/', supplier({ manufacturer_part: pk })[2])
    assert.strictEqual(reply.status, 201)
    const update = await send('PATCH', '/api/parameter/3950/', { data: '10 ohm' })
    assert.strictEqual(update.status, 200)
    // A deleted Part is missing whatever its update sends.
    await fake.deletePart('3941')
    const gone = await send('PATCH', '/api/part/3941/', { image: 'x' })
    assert.deepEqual(gone, caseNamed('part_read_deleted').response)
  })

  test('a list describes the Part the run created', async () => {
    await fake.seedCatalogue({
      companies: [{ pk: 3960, name: 'Describer', is_manufacturer: true, is_supplier: true }],
    })
    const { pk: part, name } = await createPart()
    const described = { pk: part, name, IPN: '', description: '', image: null, active: true }
    for (const [path, body] of [
      ['/api/company/part/manufacturer/', { manufacturer: 3960, MPN: 'D' }],
      ['/api/company/part/', { supplier: 3960, SKU: 'D' }],
    ] as const) {
      assert.strictEqual((await send('POST', path, { ...body, part })).status, 201)
      const listed = await send('GET', `${path}?part=${part}&part_detail=true&limit=100`)
      const [row] = (listed.body as { results: Json[] }).results
      assert.deepEqual(row!.part_detail, described, path)
    }
    await fake.seedMatch({
      manufacturerParts: [
        { pk: 3961, part: 99999, mpn: 'U', manufacturer: 3960, manufacturer_name: 'Describer' },
      ],
    })
    await refuses([
      ['GET', '/api/company/part/manufacturer/?part=99999&part_detail=true&limit=100'],
    ])
  })

  test('two requests for one unique record store it once', async () => {
    await fake.seedMatch({ parts: [{ pk: 3970, name: 'Raced' }] })
    await fake.seedCatalogue({
      companies: [{ pk: 3971, name: 'Raced', is_manufacturer: true, is_supplier: true }],
      templates: [{ pk: 3972, name: 'Raced' }],
    })
    const upload = () =>
      sendAttachment(
        { model_type: 'company', model_id: '3971', comment: 'Archive' },
        'raced.pdf',
        'application/pdf',
        Buffer.from('x'),
      )
    const post = (path: string, body: Json) => () => send('POST', path, body)
    for (let round = 0; round < 5; round += 1) {
      const name = `Raced ${round}`
      const code = `RACED-${round}`
      const maker = post('/api/company/', { name, is_manufacturer: true, is_supplier: false })
      const supplier = (named: string) =>
        post('/api/company/', {
          name: named,
          description: '',
          is_supplier: true,
          is_manufacturer: false,
        })
      const part = { part: 3970, manufacturer: 3971, MPN: code }
      const parameter = { model_type: 'part', model_id: 3970 + round, template: 3972, data: 'x' }
      const twice = (request: () => Promise<Reply>) => [request, request]
      for (const [requests, refusal] of [
        [[maker, supplier(name)], 400],
        [twice(supplier(`${name} sold`)), 400],
        [twice(post('/api/company/part/manufacturer/', part)), 501],
        [twice(post('/api/company/part/', { part: 3970, supplier: 3971, SKU: code })), 501],
        [twice(post('/api/parameter/', parameter)), 501],
        ...(round === 0 ? [[twice(upload), 501] as const] : []),
      ] as const) {
        const replies = await Promise.all(requests.map((request) => request()))
        const statuses = replies.map((reply) => reply.status).sort()
        assert.deepEqual(statuses, [201, refusal], JSON.stringify(replies))
      }
    }
  })

  test('a stock create whose details fail to store leaves no item', async () => {
    const before = (await fake.items()).length
    await db.pool.query(
      'ALTER TABLE fake_stock_detail ADD CONSTRAINT refused CHECK (false) NOT VALID',
    )
    try {
      const failed = await fetch(`${fake.origin}/api/stock/`, {
        method: 'POST',
        headers: { authorization: `Token ${FAKE_WRITER_TOKEN}` },
        body: JSON.stringify({ ...STOCK_BODY, status: 50 }),
      })
      assert.strictEqual(failed.status, 500)
    } finally {
      await db.pool.query('ALTER TABLE fake_stock_detail DROP CONSTRAINT refused')
    }
    assert.strictEqual((await fake.items()).length, before)
  })

  test('faults: a tags update can be lost, land late or never, and read back in part', async () => {
    const item = await createItem()
    const patch = (tags: string[]) => send('PATCH', `/api/stock/${item}/?tags=true`, { tags })
    await lost('stock_tags_lost', () => patch(['NOS', NSN_TAG]))
    assert.deepEqual(await tagsOf(item), ['NOS', NSN_TAG])

    await fake.fault('stock_tags_partial')
    assert.deepEqual(await tagsOf(item), ['NOS'])
    await fake.fault('none')
    assert.deepEqual(await tagsOf(item), ['NOS', NSN_TAG])

    await lost('stock_tags_deferred', () => patch(['late']))
    assert.deepEqual(await tagsOf(item), ['NOS', NSN_TAG])
    assert.strictEqual(await fake.commitDeferredTags(), 1)
    assert.deepEqual(await tagsOf(item), ['late'])

    await lost('stock_tags_deferred', () => patch(['never']))
    assert.strictEqual(await fake.dropDeferredTags(), 1)
    assert.strictEqual(await fake.commitDeferredTags(), 0)
    assert.deepEqual(await tagsOf(item), ['late'])

    await lost('stock_tags_deferred', () => patch(['orphan']))
    await fake.deleteItem(String(item))
    assert.strictEqual(await fake.commitDeferredTags(), 0)
  })

  test('faults: a parameter changes once between two reads', async () => {
    await fake.seedMatch({
      parameters: [{ pk: 3801, model_type: 'part', model_id: 13, template: 3800, data: 'first' }],
    })
    await fake.seedCatalogue({ templates: [{ pk: 3800, name: 'Changing 3800' }] })
    const read = async () => ((await send('GET', '/api/parameter/3801/')).body as Json).data
    await fake.fault('parameter_changes_after_read')
    assert.strictEqual(await read(), 'first')
    assert.strictEqual(await read(), 'edited')
    await send('PATCH', '/api/parameter/3801/', { data: 'planned' })
    assert.strictEqual(await read(), 'planned')
    assert.strictEqual(await read(), 'planned')
  })

  test('faults: a parameter changes only to another value its template takes', async () => {
    await fake.seedCatalogue({
      templates: [
        { pk: 3820, name: 'Changing flag', checkbox: true },
        { pk: 3821, name: 'Changing grade', choices: 'Commercial, Military' },
        { pk: 3822, name: 'Changing ohms', units: 'ohm' },
        { pk: 3823, name: 'Changing text' },
        { pk: 3824, name: 'One grade', choices: 'Commercial' },
      ],
    })
    const seeds = [
      [3830, 3820, 'True', 'False'],
      [3831, 3821, 'Commercial', 'Military'],
      [3832, 3822, '1', '2'],
      [3833, 3823, 'edited', 'edited again'],
    ] as const
    const seeded = (pk: number, template: number, data: string) => ({
      pk,
      model_type: 'part',
      model_id: 3840,
      template,
      data,
    })
    await fake.seedMatch({
      parameters: [
        ...seeds.map(([pk, template, data]) => seeded(pk, template, data)),
        seeded(3834, 3824, 'Commercial'),
        seeded(3835, 99999, 'x'),
      ],
    })
    const read = async (pk: number) =>
      ((await send('GET', `/api/parameter/${pk}/`)).body as Json).data
    for (const [pk, , before, after] of seeds) {
      await fake.fault('parameter_changes_after_read')
      assert.deepEqual([await read(pk), await read(pk)], [before, after])
      await fake.changeOwnRecord('parameter', String(pk))
      assert.strictEqual(await read(pk), before)
    }
    await fake.fault('parameter_changes_after_read')
    await refuses([
      ['GET', '/api/parameter/3834/'],
      ['GET', '/api/parameter/3835/'],
    ])
    await fake.fault('none')
    assert.strictEqual(await read(3834), 'Commercial')
    await expect(fake.changeOwnRecord('parameter', '3834')).rejects.toThrow(
      'fake_unmodelled_parameter_change',
    )
  })

  test('faults: the /5 lists and stored catalogue records can be unavailable', async () => {
    await fake.fault('read_unavailable')
    for (const path of [
      '/api/part/category/?top_level=true&ordering=name&limit=100',
      '/api/parameter/template/?name=x&limit=100',
      '/api/company/?name=x&limit=100',
    ]) {
      assert.strictEqual((await send('GET', path)).status, 503, path)
    }
    await fake.seedCatalogue({ templates: [{ pk: 3901, name: 'Unread' }] })
    for (const fault of ['mapping_unavailable', 'parameter_read_unavailable']) {
      await fake.fault(fault)
      assert.strictEqual((await send('GET', '/api/parameter/template/3901/')).status, 503, fault)
    }
    await fake.fault('none')
    assert.strictEqual((await send('GET', '/api/parameter/template/3901/')).status, 200)
  })

  test('the /4 behaviour still refuses every /5 request', async () => {
    const other = await isolatedDatabase({ migrate: false })
    const fourth = await inventoryFake(
      other.pool,
      0,
      false,
      false,
      true,
      true,
      '127.0.0.1',
      'inventree-1.5.0',
    )
    const headers = { authorization: `Token ${FAKE_WRITER_TOKEN}` }
    try {
      for (const [method, path, body] of [
        ['GET', '/api/part/category/?top_level=true&ordering=name&limit=100'],
        ['POST', '/api/part/category/', { name: 'x' }],
        ['GET', '/api/parameter/template/?name=x&limit=100'],
        ['POST', '/api/parameter/template/', { name: 'x' }],
        ['POST', '/api/part/category/parameters/', { category: 1, template: 1 }],
        ['GET', '/api/company/?name=x&limit=100'],
        ['PATCH', '/api/stock/7101/?tags=true', { tags: ['NOS'] }],
        ['POST', '/api/stock/', { ...STOCK_BODY, status: 50 }],
      ] as const) {
        const response = await fetch(`${fourth.origin}${path}`, {
          method,
          headers,
          body: body && JSON.stringify(body),
        })
        await response.body?.cancel()
        assert.strictEqual(response.status, 501, `${method} ${path}`)
      }
    } finally {
      await fourth.close()
      await other.dispose()
    }
  })

  test('the manual fixture runs a /4 deployment on the /5 fake, and only that', async () => {
    await expect(manualFixture({ fifthFake: true })).rejects.toThrow('fifth_fake_needs_fourth')
    const fixture = await manualFixture({ fourth: true, fifthFake: true })
    const list = async () => {
      const response = await fetch(
        `${fixture.fake.origin}/api/part/category/?top_level=true&ordering=name&limit=100`,
        { headers: { authorization: `Token ${FAKE_READER_TOKEN}` } },
      )
      return { status: response.status, body: await response.json() }
    }
    try {
      const deployment = await fixture.db.pool.query(
        'SELECT build, capability FROM executor_deployment WHERE id = $1',
        [fixture.runnerConfig.deploymentId],
      )
      assert.deepEqual(deployment.rows, [
        { build: 'bench-effects/4', capability: 'owned-fake-effects/4' },
      ])
      const empty = { count: 0, next: null, previous: null, results: [] }
      assert.deepEqual(await list(), { status: 200, body: empty })
      await fixture.restartFake()
      assert.deepEqual(await list(), { status: 200, body: empty })
    } finally {
      await fixture.dispose()
    }
  })
})
