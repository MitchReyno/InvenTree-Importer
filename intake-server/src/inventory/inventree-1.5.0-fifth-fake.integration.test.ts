import { useSystemClock } from '#test/support/clocks.ts'
import { until } from '@invimport/test-kit/io'
import { assert, expect, afterAll, beforeAll, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { companyMultipart } from '#/execution/company-wire.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { matchListPath, type MatchListOperation } from '#/inventory/transport.ts'
import { without } from '#test/fixtures/inventree-1.5.0-shared.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { FRONT_DOOR, LOST_REPLIES } from '#test/fixtures/inventree-1.5.0-fifth-fake.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#/dev/fake-tokens.ts'
import { parseAttachmentMultipart } from '#test/fixtures/part-attachment-fake.ts'
import { manualFixture } from '#test/support/manual.ts'
import { recordingsOf, type RecordedStep } from '#test/support/inventree-recordings.ts'

const { caseNamed, sequenceNamed } = recordingsOf('1.7.8')

useSystemClock()

describe('inventree-1.5.0-fifth-fake', () => {
  // Replays the 1.7.8 recordings (`tests/fixtures/inventree-1.7.8/`) against the owned fake in
  // its `/5` behaviour. PKs differ, so each replay maps the recorded records to the fake's.

  type Json = Record<string, unknown>
  type Reply = { status: number; body: unknown }
  /**
   * Recorded PKs to the fake's. Where one replay names two records by the same number, a key says
   * which field it is for, such as `category:2`.
   */
  type Pks = Record<number | string, number>

  /** Reply fields that name a record by PK. */
  const PK_FIELDS = new Set([
    'pk',
    'parent',
    'category',
    'template',
    'part',
    'manufacturer',
    'supplier',
    'manufacturer_part',
    'model_id',
  ])
  /** Stock reply fields describing the Part and location records, which the fake doesn't hold. */
  const OMITTED_STOCK_KEYS = [
    'part_detail',
    'location_detail',
    'location_path',
    'supplier_part_detail',
  ]
  // The fields each reply has where the fake answers fewer than the recording: a reply that loses
  // one, or gains one, fails.
  const PART_FIELDS = ['pk', 'name', 'IPN', 'description', 'category', 'image', 'active']
  const BRIEF_PART_FIELDS = ['pk', 'name', 'IPN', 'description', 'image', 'active']
  const PARAMETER_FIELDS = ['pk', 'template', 'model_type', 'model_id', 'data', 'template_detail']
  const MANUFACTURER_PART_FIELDS = ['pk', 'part', 'MPN', 'manufacturer']
  const SUPPLIER_PART_FIELDS = [
    ...['pk', 'part', 'SKU', 'supplier', 'manufacturer_part'],
    ...['pack_quantity_native', 'packaging'],
  ]
  const LISTED_ATTACHMENT_FIELDS = [
    'pk',
    'model_type',
    'model_id',
    'attachment',
    'filename',
    'link',
    'comment',
    'upload_date',
  ]
  const PNG = Buffer.from(
    sequenceNamed('sequence_part_image_proxy_download').steps[1]!.response.bytes_base64!,
    'base64',
  )
  const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex')
  const MAKER_LIST = 'manufacturer_detail=true&part_detail=true&ordering=MPN'
  const SUPPLIER_LIST = 'supplier_detail=true&part_detail=true&ordering=SKU'
  const NSN_TAG = 'nsn:5961-00-123-4567'
  const STOCK_BODY = { part: 1, quantity: '3', location: 2 }

  let db: Awaited<ReturnType<typeof isolatedDatabase>>
  let fake: Awaited<ReturnType<typeof inventoryFake>>

  function fifthFake(pool: typeof db.pool) {
    return inventoryFake(pool, 0, false, true, true, 'inventree-1.5.0-fifth')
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

  /** A form in the app's image framing, as `companyMultipart` and `partImageMultipart` build it. */
  function imageForm(file: Buffer, fields: Record<string, string> = {}) {
    const operationKey = randomUUID()
    const evidence = {
      byteSize: String(file.length),
      blobDigest: createHash('sha256').update(file).digest('hex'),
      mediaType: file === JPEG ? 'image/jpeg' : 'image/png',
    } as MediaPlanEvidence
    return companyMultipart(operationKey, fields, evidence, file)
  }

  async function sendForm(
    method: string,
    path: string,
    form: { body: Buffer; contentType: string },
  ): Promise<Reply> {
    const response = await fetch(`${fake.origin}${path}`, {
      method,
      headers: { authorization: `Token ${FAKE_WRITER_TOKEN}`, 'content-type': form.contentType },
      body: new Uint8Array(form.body),
    })
    return { status: response.status, body: await response.json() }
  }

  async function download(path: string) {
    const response = await fetch(`${fake.origin}${path}`, {
      headers: { authorization: `Token ${FAKE_WRITER_TOKEN}` },
    })
    return {
      type: response.headers.get('content-type'),
      bytes: Buffer.from(await response.arrayBuffer()),
    }
  }

  function only(value: unknown, fields: string[]): Json {
    return Object.fromEntries(fields.map((name) => [name, (value as Json)[name]]))
  }

  /** `within` is the record a `<field>_detail` describes, whose own `pk` that field names. */
  function withPks(value: unknown, pks: Pks, key = '', within = ''): unknown {
    if (PK_FIELDS.has(key) && (typeof value === 'number' || /^[0-9]+$/.test(String(value)))) {
      const field = key === 'pk' && within ? within : key
      const mapped = pks[`${field}:${String(value)}`] ?? pks[Number(value)] ?? Number(value)
      return typeof value === 'number' ? mapped : String(mapped)
    }
    if (Array.isArray(value)) {
      return value.map((each) => withPks(each, pks))
    }
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([name, each]) => [
          name,
          withPks(each, pks, name, key.replace(/_detail$/, '')),
        ]),
      )
    }
    if (typeof value === 'string' && value.startsWith('http://inventree.test')) {
      return pathWithPks(value.replace('http://inventree.test', fake.origin), pks)
    }
    return value
  }

  function pathWithPks(path: string, pks: Pks) {
    return path
      .replace(
        /([?&])(parent|part|manufacturer|supplier|model_id)=(\d+)/g,
        (_all, mark, name, pk) =>
          [mark, name, '=', pks[`${name}:${pk}`] ?? pks[Number(pk)] ?? pk].join(''),
      )
      .replace(/\/(\d+)\//, (_all, pk) => `/${pks[`pk:${pk}`] ?? pks[Number(pk)] ?? pk}/`)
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

  const noteOn = (item: number, content = '<p>x</p>') => ({
    model_type: 'stockitem',
    model_id: item,
    title: 'Import notes',
    content,
  })

  async function notesOn(item: number) {
    return (await fake.notes()).filter((note) => note.model_id === item)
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

  /** A recorded list's first row, which has a detail read's fields, less the omitted counts. */
  function readShape(list: string, pks: Pks) {
    const [row] = (caseNamed(list).response.body as { results: Json[] }).results
    const counts = ['part_count', 'parts_supplied', 'parts_manufactured']
    return withPks(without(row!, counts), pks) as Json
  }

  /** A location create as the app sends it. */
  function place(name: string, parent: string | null = null) {
    return { name, description: '', parent }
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
    for (const name of [
      'category_list_for_parent',
      'category_list_for_parent_by_name',
      'category_list_for_parent_by_name_other_case',
      'category_list_for_parent_by_name_prefix',
      'category_list_top_level_by_name',
    ]) {
      await replayList(name, pks, ['part_count'])
    }
    const read = await send('GET', `/api/part/category/${pks[2]}/`)
    assert.deepEqual(read, { status: 200, body: readShape('category_list_for_parent', pks) })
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
        { pk: 3121, name: 'bi085-recording' },
        { pk: 3122, name: 'bi085-recording-memory', parent: 3121 },
      ],
    })
    // The recorded server numbered the category, the template and the link alike.
    const linked: Pks = { 'category:2': 3122, 'parent:1': 3121, 'template:2': pks[2]! }
    await replayCreate('category_parameter_create', linked)
    await replayCreate('category_parameter_create_duplicate', linked)
    const link = caseNamed('category_parameter_create').response.body as Json
    const read = await send('GET', `/api/part/category/parameters/${linked[1]}/`)
    assert.deepEqual(read, { status: 200, body: withPks(link, linked) })
    const listed = await send('GET', '/api/part/category/parameters/?category=3122&limit=100')
    const template = await send('GET', `/api/parameter/template/${pks[2]}/`)
    assert.deepEqual((listed.body as { results: Json[] }).results, [
      {
        pk: linked[1],
        category: 3122,
        template: pks[2],
        template_detail: template.body,
        default_value: '',
      },
    ])
    assert.deepEqual(
      template.body,
      withPks(caseNamed('template_create_units').response.body, pks) as Json,
    )
  })

  test('manufacturer creates, name clashes and company lists replay the recordings', async () => {
    const pks: Pks = {}
    await fake.seedCatalogue({
      companies: [
        {
          pk: 6,
          name: 'bi085-recording-dual',
          is_manufacturer: false,
          is_supplier: true,
        },
      ],
    })
    for (const name of [
      'manufacturer_create',
      'manufacturer_create_duplicate_name',
      'manufacturer_create_clashes_with_supplier',
    ]) {
      await replayCreate(name, pks)
    }
    // This list was read before the name in another case was created.
    const counts = ['parts_supplied', 'parts_manufactured']
    await replayList('company_list_by_name_other_case', pks, counts)
    await replayCreate('manufacturer_create_duplicate_name_other_case', pks)
    for (const name of [
      'company_list_by_name',
      'company_list_by_name_same_case',
      'company_list_by_name_prefix',
      'company_list_manufacturer_by_name_supplier_only',
    ]) {
      await replayList(name, pks, counts)
    }
    const read = await send('GET', `/api/company/${pks[5]}/`)
    assert.deepEqual(read, { status: 200, body: readShape('company_list_by_name_same_case', pks) })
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

  test('a stock create’s notes are dropped, since 1.7 has no such field', async () => {
    const step = sequenceNamed('sequence_stock_create_notes_field').steps[0]!
    const created = await sendRecorded(step)
    assert.strictEqual(created.status, step.response.status)
    const row = (created.body as Json[])[0]!
    assert.notProperty(row, 'notes')
    assert.deepEqual(await notesOn(Number(row.pk)), [])
  })

  test('note creates and reads replay the recordings', async () => {
    const variable = ['updated', 'updated_by', 'updated_by_detail']
    const item = await createItem()
    const pks: Pks = { 'model_id:26': item, 'model_id:99999': 99999 }
    const replay = async (step: RecordedStep) => {
      const reply = await sendRecorded(step, pks)
      const recorded = step.response.body as Json
      if (step.response.status === 201) {
        pks[`pk:${String(recorded.pk)}`] = Number((reply.body as Json).pk)
      }
      assert.strictEqual(reply.status, step.response.status, JSON.stringify(reply.body))
      assert.deepEqual(without(reply.body, variable), without(withPks(recorded, pks), variable))
    }
    for (const name of [
      'note_create',
      'note_create_same_title',
      'note_create_item_missing',
      'note_create_title_too_long',
      'note_read',
    ]) {
      await replay(caseNamed(name))
    }
    const kept = sequenceNamed('sequence_note_content_kept').steps
    for (const step of kept) {
      const { body } = await sendRecorded(step, { 'model_id:27': item })
      assert.strictEqual((body as Json).content, (step.response.body as Json).content)
    }
    await fake.deleteNote(String(pks['pk:1']))
    assert.deepEqual(
      await send('GET', `/api/note/${pks['pk:1']}/`),
      caseNamed('note_read_without_view_role').response,
    )
  })

  test('a note whose text InvenTree changes, or on another model, gets 501', async () => {
    const item = await createItem()
    const changed = sequenceNamed('sequence_note_content_changed').steps
    await refuses([
      ...changed.map(
        (step) =>
          [
            'POST',
            '/api/note/',
            noteOn(item, String((step.request.body as Json).content)),
          ] as const,
      ),
      ['POST', '/api/note/', { ...noteOn(item), model_type: 'part' }],
      ['POST', '/api/note/', { ...noteOn(item), content: '' }],
      ['POST', '/api/note/', { ...noteOn(item), primary: true }],
      ['GET', `/api/note/?model_type=stockitem&model_id=${item}&limit=100`],
      ['PATCH', '/api/note/1/', { content: '<p>x</p>' }],
    ])
    await fake.fault('reject_stock_note')
    assert.strictEqual((await send('POST', '/api/note/', noteOn(item))).status, 400)
    await fake.fault('none')
    assert.deepEqual(await notesOn(item), [])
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
    const priced = await createItem({ purchase_price: '5', purchase_price_currency: 'AUD' })
    const key = { barcode: `bi1:${randomUUID()}:priced`, stockitem: priced }
    await send('POST', '/api/barcode/link/', key)
    const refused = (await send('POST', '/api/barcode/link/', key)).body as typeof scanned
    assert.strictEqual(refused.stockitem.instance.purchase_price, '5.0')
    await send('PATCH', `/api/stock/${priced}/`, { tags: ['kept'] })
    const patched = await send('PATCH', `/api/stock/${priced}/`, steps[1]!.request.body)
    assert.deepEqual((patched.body as Json).tags, ['kept'])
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
    const items: Pks = { 20: await createItem(), 21: await createItem() }
    for (const step of sequenceNamed('sequence_stock_tags_replace').steps) {
      const reply = await sendRecorded(step, items)
      const expected = withPks(step.response.body, items) as Json
      assert.deepEqual(
        { status: reply.status, body: shown(reply.body, expected) },
        { status: step.response.status, body: expected },
      )
    }
  })

  test('a Part’s tags read back by name, and its create lists them as sent', async () => {
    const tags = ['tag-order-b', 'Tag-order-c', 'tag-order-a']
    const part = { name: 'Tagged', category: '81', tags, copy_category_parameters: false }
    const created = (await send('POST', '/api/part/', part)).body as Json
    assert.deepEqual(created.tags, tags)
    const byName = ['Tag-order-c', 'tag-order-a', 'tag-order-b']
    const path = `/api/part/${String(created.pk)}/`
    const read = (await send('GET', `${path}?tags=true`)).body as Json
    assert.deepEqual(read.tags, byName)
    const patched = (await sendForm('PATCH', path, imageForm(PNG))).body as Json
    // In what order a write that leaves the tags alone answers them is unrecorded.
    assert.deepEqual([...(patched.tags as string[])].sort(), byName)
  })

  test('the tag list holds every record’s tags by name, or those a search finds', async () => {
    await fake.holdTag('Listed one')
    await fake.holdTag('LISTED two')
    const seller = { pk: 4590, name: 'Tagged seller', is_manufacturer: false, is_supplier: true }
    await fake.seedCatalogue({ companies: [seller] })
    await fake.holdTag('PROCURED one')
    await fake.holdTag('Procured 10\u2126')
    await fake.holdTag('Stra\u00dfe')
    const ordered = await send('POST', '/api/order/po/', {
      supplier: 4590,
      tags: ['Procured', 'Procured ONE', 'Procured 10\u2126', 'Procured 10\u03a9'],
    })
    assert.strictEqual(ordered.status, 201)
    const list = async (query: string) => {
      const reply = await send('GET', `/api/tag/?${query}ordering=name&limit=1&offset=0`)
      const { count, results } = reply.body as { count: number; results: Json[] }
      return [count, results.map((row) => row.name)]
    }
    assert.deepEqual(await list('search=listed&'), [2, ['Listed one']])
    assert.deepEqual(await list('search=two+LISTED&'), [1, ['LISTED two']])
    // The order took the spelling already held, so that tag is listed once. The ohm sign and Greek
    // omega differ in upper case, so those are two.
    assert.deepEqual(await list('search=procured&'), [4, ['Procured']])
    assert.deepEqual(await list('search=STRASSE&'), [0, []])
    assert.deepEqual(await list('search=procured+one&'), [1, ['PROCURED one']])
    assert.isAtLeast((await list(''))[0] as number, 4)
  })

  test('a stock or Part tag keeps the spelling another record holds', async () => {
    await fake.holdTag('held-Spelling')
    const item = await createItem()
    await send('PATCH', `/api/stock/${item}/?tags=true`, { tags: ['HELD-SPELLING'] })
    assert.deepEqual(await tagsOf(item), ['held-Spelling'])
    // A Part shares the same tags, and the micro sign is Greek mu's upper case.
    await fake.holdTag('10\u03bcF')
    const part = { name: 'Spelled', category: 81, copy_category_parameters: false }
    const made = await send('POST', '/api/part/', { ...part, tags: ['10\u00b5F'] })
    assert.deepEqual((made.body as Json).tags, ['10\u03bcF'])
    const missing = await send('PATCH', '/api/stock/99999/?tags=true', { tags: ['a'] })
    assert.deepEqual(missing, caseNamed('stock_read_deleted').response)
  })

  test('a parameter PATCH replays the recording', async () => {
    await fake.seedMatch({
      parameters: [{ pk: 3003, model_type: 'part', model_id: 1, template: 3164, data: '4700' }],
    })
    await fake.seedCatalogue({
      templates: [{ pk: 3164, name: 'Resistance 3164', units: 'ohm' }],
    })
    const pks: Pks = { 'pk:1': 3003, 'template:2': 3164, 'model_id:1': 1 }
    for (const step of sequenceNamed('sequence_parameter_update').steps) {
      const reply = await sendRecorded(step, pks)
      assert.strictEqual(reply.status, step.response.status)
      // The recording is trimmed of its template, which `parameter_create.json` shows whole.
      const template = (reply.body as Json).template_detail as Json
      const recorded = (caseNamed('parameter_create').response.body as Json).template_detail as Json
      assert.deepEqual(template, { ...recorded, pk: 3164, name: 'Resistance 3164' })
      // It is recorded, but the fake can't work it out for other values.
      assert.deepEqual(
        without(reply.body, ['template_detail']),
        without(withPks(step.response.body, pks), ['data_numeric']),
      )
    }
  })

  test('a locked Part refuses its parameters’ writes, and takes a company part', async () => {
    // `check_parameter_save` (part/models.py): read from 1.5.0's source, not recorded.
    const locked = {
      status: 400,
      body: { non_field_errors: ['Cannot modify parameters of a locked part'] },
    }
    await fake.seedCatalogue({
      templates: [
        { pk: 3170, name: 'Locked note' },
        { pk: 3171, name: 'Locked grade' },
      ],
      companies: [{ pk: 3172, name: 'Locked maker', is_manufacturer: true, is_supplier: false }],
    })
    await fake.seedMatch({
      parts: [{ pk: 3173, name: 'Locked' }],
      parameters: [{ pk: 3174, model_type: 'part', model_id: 3173, template: 3170, data: 'old' }],
    })
    const lock = async () => ((await send('GET', '/api/part/3173/?tags=true')).body as Json).locked
    const change = () => send('PATCH', '/api/parameter/3174/', { data: 'new' })
    const add = () =>
      send('POST', '/api/parameter/', {
        model_type: 'part',
        model_id: '3173',
        template: '3171',
        data: 'A',
      })
    assert.strictEqual(await lock(), false)
    await fake.lockPart('3173')
    assert.strictEqual(await lock(), true)
    assert.deepEqual([await change(), await add()], [locked, locked])
    const part = { part: '3173', manufacturer: '3172', MPN: 'LOCKED-1' }
    assert.strictEqual((await send('POST', '/api/company/part/manufacturer/', part)).status, 201)
    await fake.lockPart('3173', false)
    assert.deepEqual([(await change()).status, (await add()).status], [200, 201])
  })

  test('a value outside a template’s choices, and a company without the role, are refused', async () => {
    // `Parameter.clean` (common/models.py) and the company fields' querysets
    // (company/serializers.py): read from 1.5.0's source, not recorded.
    await fake.seedCatalogue({
      templates: [{ pk: 3180, name: 'Refusing grade', choices: 'Commercial, Military' }],
      companies: [
        { pk: 3181, name: 'Refusing maker', is_manufacturer: true, is_supplier: false },
        { pk: 3182, name: 'Refusing seller', is_manufacturer: false, is_supplier: true },
      ],
    })
    await fake.seedMatch({
      parts: [{ pk: 3183, name: 'Refusing' }],
      parameters: [
        { pk: 3184, model_type: 'part', model_id: 3183, template: 3180, data: 'Military' },
      ],
    })
    assert.deepEqual(await send('PATCH', '/api/parameter/3184/', { data: 'Industrial' }), {
      status: 400,
      body: { data: ['Invalid choice for parameter value'] },
    })
    const refusal = (field: string, pk: string) => ({
      status: 400,
      body: { [field]: [`Invalid pk "${pk}" - object does not exist.`] },
    })
    const maker = { part: '3183', manufacturer: '3182', MPN: 'ROLE-M' }
    const seller = { part: '3183', supplier: '3181', SKU: 'ROLE-S' }
    assert.deepEqual(
      await send('POST', '/api/company/part/manufacturer/', maker),
      refusal('manufacturer', '3182'),
    )
    assert.deepEqual(await send('POST', '/api/company/part/', seller), refusal('supplier', '3181'))
    await fake.setCompanyRoles('3181', { manufacturer: true, supplier: true })
    assert.strictEqual((await send('POST', '/api/company/part/', seller)).status, 201)
  })

  test('a selection list replaces the choices, and a value taken once is refused again', async () => {
    // `get_choices`, `Parameter.clean` and `validate_uniqueness` (common/models.py): read from
    // 1.7.8's source, not recorded.
    await fake.seedCatalogue({
      templates: [
        { pk: 3185, name: 'Listed grade', choices: 'Industrial', selectionlist: 31 },
        { pk: 3186, name: 'Taken once', unique: 1 },
        { pk: 3187, name: 'Ohms once', units: 'ohm', unique: 1 },
      ],
      selectionEntries: [
        { pk: 311, list: 31, value: 'Commercial' },
        { pk: 312, list: 31, value: 'Military', active: false },
      ],
    })
    const row = { model_type: 'part', model_id: 3188 }
    await fake.seedMatch({
      parts: [
        { pk: 3188, name: 'Has them' },
        { pk: 3189, name: 'Wants them' },
        { pk: 3196, name: 'Has a sharp s' },
      ],
      parameters: [
        { pk: 3193, template: 3186, data: 'AB-1', ...row },
        { pk: 3194, template: 3187, data: '1 kΩ', ...row },
        { pk: 3195, template: 3186, data: 'Straße', model_type: 'part', model_id: 3196 },
      ],
    })
    const page = 'limit=100&offset=0'
    const pks = async (path: string) =>
      ((await send('GET', `${path}&${page}`)).body as { results: Json[] }).results.map(
        ({ pk }) => pk,
      )
    const listed = await send('GET', `/api/selection/31/entry/?active=true&${page}`)
    assert.deepEqual(
      (listed.body as { results: Json[] }).results.map(({ value }) => value),
      ['Commercial'],
    )
    const add = (template: string, data: string) =>
      send('POST', '/api/parameter/', { model_type: 'part', model_id: '3189', template, data })
    const taken = { status: 400, body: { data: ['Parameter value must be unique'] } }
    const choice = { status: 400, body: { data: ['Invalid choice for parameter value'] } }
    for (const value of ['Industrial', 'Military', 'commercial']) {
      assert.deepEqual(await add('3185', value), choice, value)
    }
    assert.deepEqual(await add('3186', 'ab-1'), taken)
    assert.deepEqual(await add('3186', 'STRAßE'), taken)
    assert.deepEqual(await add('3187', '1000'), taken)
    for (const value of ['1000.000001', '1e3', '0.1e1 kΩ']) {
      assert.deepEqual(await add('3187', value), taken, value)
    }
    assert.deepEqual(
      await pks(`/api/part/?parameter_3187=1000&ordering=name`),
      await pks(`/api/part/?parameter_3186=AB-1&ordering=name`),
    )
    assert.deepEqual(await pks(`/api/part/?parameter_3186=ab-1&ordering=name`), [])
    assert.deepEqual(await pks(`/api/parameter/?template=3186&search=ab&ordering=data`), [3193])
    for (const [template, value] of [
      ['3185', 'Commercial'],
      ['3186', 'STRASSE'],
      ['3187', '1001'],
    ] as const) {
      assert.strictEqual((await add(template, value)).status, 201, value)
    }
  })

  test('a Part that isn’t purchaseable refuses its company parts, listed or created', async () => {
    // `limit_choices_to` on both `part` fields (company/models.py): read from 1.5.0's source, not
    // recorded.
    await fake.seedCatalogue({
      companies: [{ pk: 3190, name: 'Both', is_manufacturer: true, is_supplier: true }],
    })
    await fake.seedMatch({
      parts: [{ pk: 3191, name: 'Made here' }],
      manufacturerParts: [
        { pk: 3192, part: 3191, mpn: 'M', manufacturer: 3190, manufacturer_name: 'Both' },
      ],
    })
    const requests = [
      ['/api/company/part/manufacturer/', MAKER_LIST, { manufacturer: '3190', MPN: 'N' }],
      ['/api/company/part/', SUPPLIER_LIST, { supplier: '3190', SKU: 'N' }],
    ] as const
    const page = '&part=3191&limit=100&offset=0'
    const flag = async () => ((await send('GET', '/api/part/3191/')).body as Json).purchaseable
    await fake.setPurchaseable('3191', false)
    assert.strictEqual(await flag(), false)
    for (const [path, list, fields] of requests) {
      const invalid = 'Select a valid choice. That choice is not one of the available choices.'
      assert.deepEqual(await send('GET', `${path}?${list}${page}`), {
        status: 400,
        body: { part: [invalid] },
      })
      assert.deepEqual(await send('POST', path, { part: '3191', ...fields }), {
        status: 400,
        body: { part: ['Invalid pk "3191" - object does not exist.'] },
      })
    }
    // A part it already had can still be read, and stock isn't limited to purchaseable Parts.
    assert.strictEqual((await send('GET', '/api/company/part/manufacturer/3192/')).status, 200)
    const stock = `/api/stock/?include_variants=false&part_detail=true&ordering=part${page}`
    assert.strictEqual((await send('GET', stock)).status, 200)
    await fake.setPurchaseable('3191', true)
    assert.strictEqual(await flag(), true)
    for (const [path, list, fields] of requests) {
      assert.strictEqual((await send('GET', `${path}?${list}${page}`)).status, 200)
      assert.strictEqual((await send('POST', path, { part: '3191', ...fields })).status, 201)
    }
  })

  test('manufacturer and supplier parts created on a Part are listed, paged as recorded', async () => {
    const part = 3113
    const pks: Pks = {
      'part:1': part,
      'manufacturer:5': 3107,
      'supplier:1': 3109,
      'supplier:3': 3110,
    }
    const names = { 3107: 'Listed maker', 3109: 'Listed supplier' }
    await fake.seedCatalogue({
      companies: [
        { pk: 3107, name: names[3107], is_manufacturer: true, is_supplier: false },
        { pk: 3109, name: names[3109], is_manufacturer: false, is_supplier: true },
      ],
    })
    await fake.seedMatch({
      parts: [
        { pk: part, name: 'bi085-recording-part', ipn: 'bi085-rec-1', description: 'Recorded' },
      ],
    })
    const create = async (path: string, body: Json) => {
      const reply = await send('POST', path, { ...body, part })
      assert.strictEqual(reply.status, 201)
      return Number((reply.body as Json).pk)
    }
    const makers = '/api/company/part/manufacturer/'
    const recordedMpn = { manufacturer: 3107, MPN: 'bi085-recording-MPN-1' }
    const maker = await create(makers, recordedMpn)
    const sku = { supplier: 3109, SKU: 'bi085-recording-SKU-1', manufacturer_part: maker }
    const listed = { maker, seller: await create('/api/company/part/', sku) }
    pks['manufacturer_part:1'] = maker
    for (const [name, rows, company] of [
      ['manufacturer_part_list_for_part_paged', [listed.maker], 3107],
      ['manufacturer_part_list_for_part_and_manufacturer', [listed.maker], 3107],
      ['supplier_part_list_for_part_paged', [listed.seller], 3109],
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
      const role = company === 3107 ? 'manufacturer' : 'supplier'
      const fields = role === 'supplier' ? SUPPLIER_PART_FIELDS : MANUFACTURER_PART_FIELDS
      assert.deepEqual(
        actual.results,
        actual.results.map((row, index) => ({
          ...only(expected.results[index], fields),
          pk: row.pk,
          [`${role}_detail`]: { pk: company, name: names[company] },
          part_detail: only(expected.results[index]!.part_detail, BRIEF_PART_FIELDS),
        })),
        name,
      )
    }
    // It sorts before the recorded one, so that one moves to the second page.
    await create(makers, { ...recordedMpn, MPN: 'bi085-recording-MPN-0' })
    const second = await send(
      'GET',
      `/api/company/part/manufacturer/?${MAKER_LIST}&part=${part}&limit=1&offset=1`,
    )
    const page = second.body as { next: string | null; previous: string; results: Json[] }
    assert.strictEqual(page.next, null)
    assert.strictEqual(
      page.previous,
      `${fake.origin}/api/company/part/manufacturer/?limit=1&manufacturer_detail=true&ordering=MPN&part=${part}&part_detail=true`,
    )
    assert.strictEqual(page.results[0]!.pk, listed.maker)
  })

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
      assert.deepEqual(await download(path), { type: mediaType, bytes: file })
      const read = await send('GET', `/api/attachment/${String(uploaded.body.pk)}/`)
      // The create also answers the attachment's tags (`stock_attachment_upload.json`).
      assert.deepEqual(read.body, without(uploaded.body, ['tags']))
      if (name === 'manufacturer_part_attachment_upload') {
        const list = caseNamed('manufacturer_part_attachment_list')
        const listed = (await sendRecorded(list, { 'model_id:1': 3207 })).body as Json & {
          results: Json[]
        }
        assert.strictEqual(listed.count, 1)
        const recordedRow = (list.response.body as { results: Json[] }).results[0]!
        assert.deepEqual(listed.results, [
          {
            ...only(recordedRow, LISTED_ATTACHMENT_FIELDS),
            ...only(uploaded.body, ['pk', 'model_id', 'attachment', 'upload_date']),
          },
        ])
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
    const listed = (await sendRecorded(recorded, { 'model_id:25': item })).body as {
      results: Json[]
    }
    const recordedRow = (recorded.response.body as { results: Json[] }).results[0]!
    assert.deepEqual(listed.results, [
      {
        ...only(recordedRow, LISTED_ATTACHMENT_FIELDS),
        pk: uploaded.body.pk,
        model_id: item,
        attachment: `/media/attachments/stockitem/${item}/evidence.png`,
        upload_date: uploaded.body.upload_date,
      },
    ])
    await refuses([
      ['GET', '/api/attachment/?model_type=supplierpart&model_id=7&ordering=upload_date&limit=100'],
      ['GET', '/api/attachment/?model_type=company&model_id=9&ordering=upload_date&limit=100'],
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
    // A name the record already has is stored under another.
    for (const [modelType, modelId, filename, stored] of [
      ['manufacturerpart', '3307', 'datasheet.pdf', 'datasheet_copy001.pdf'],
      ['manufacturerpart', '3307', 'seeded.pdf', 'seeded_copy001.pdf'],
      ['part', '3310', 'seeded.pdf', 'seeded_copy001.pdf'],
      ['part', '3310', 'seeded.pdf', 'seeded_copy002.pdf'],
    ] as const) {
      const reply = await attach(modelType, modelId, filename)
      assert.strictEqual(reply.status, 201)
      assert.strictEqual((reply.body as Json).filename, stored)
    }
    for (const [modelType, modelId, filename, file, comment] of [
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

  test('a text field with a file name or type is refused, though older plans’ reader takes it', async () => {
    const { pk } = await createPart()
    const form = (attributes: string, type: string) =>
      Buffer.from(
        [
          '--bench-7e57\r\nContent-Disposition: form-data; name="model_type"\r\n\r\npart\r\n',
          `--bench-7e57\r\nContent-Disposition: form-data; name="model_id"\r\n\r\n${pk}\r\n`,
          `--bench-7e57\r\nContent-Disposition: form-data; name="comment"${attributes}\r\n${type}\r\nc\r\n`,
          '--bench-7e57\r\nContent-Disposition: form-data; name="attachment"; filename="bench-ab.pdf"\r\n',
          'Content-Type: application/pdf\r\n\r\nfile\r\n--bench-7e57--\r\n',
        ].join(''),
      )
    const contentType = 'multipart/form-data; boundary=bench-7e57'
    const upload = (body: Buffer) => sendForm('POST', '/api/attachment/', { body, contentType })
    for (const [attributes, type] of [
      ['', 'Content-Type: application/pdf\r\n'],
      ['; filename="bench-cd.pdf"', ''],
    ] as const) {
      const body = form(attributes, type)
      assert.strictEqual(parseAttachmentMultipart(body, contentType).comment, 'c')
      assert.strictEqual((await upload(body)).status, 501)
    }
    assert.strictEqual((await upload(form('', ''))).status, 201)
  })

  test('catalogue requests the recordings do not cover get 501 fake_unmodelled', async () => {
    await fake.seedMatch({ categories: [{ pk: 3401, name: 'Refusals' }] })
    await fake.seedCatalogue({
      templates: [{ pk: 3402, name: 'Refusals template' }],
      companies: [{ pk: 3403, name: 'Refusals', is_manufacturer: true, is_supplier: false }],
    })
    // Valid controls: the same requests with one thing right.
    const category = await send('POST', '/api/part/category/', { name: 'Fine', parent: 3401 })
    assert.strictEqual(category.status, 201)
    const template = await send('POST', '/api/parameter/template/', { name: 'Fine' })
    assert.strictEqual(template.status, 201)
    await refuses([
      ['POST', '/api/part/category/', { name: 'Child', parent: 9999 }],
      ['POST', '/api/part/category/', { name: 'Child', parent: 3401, description: 'x' }],
      ['POST', '/api/part/category/', { name: ' padded', parent: 3401 }],
      ['POST', '/api/part/category/', { name: 'a/b', parent: 3401 }],
      ['POST', '/api/part/category/', { name: 'x'.repeat(101), parent: 3401 }],
      // The name an unseeded category's detail read answers with.
      ['POST', '/api/part/category/', { name: 'Resistors' }],
      ['GET', '/api/part/category/?limit=100'],
      ['GET', '/api/part/category/?parent=3401&limit=100'],
      ['GET', '/api/part/category/?parent=3499&ordering=name&limit=100'],
      ['GET', '/api/part/category/?parent=3401&ordering=name'],
      ['GET', '/api/part/category/?search=Fine&limit=100'],
      ['POST', '/api/parameter/template/', { name: 'Gain', units: 'dB' }],
      ['POST', '/api/parameter/template/', { name: 'Both', units: 'ohm', choices: 'a, b' }],
      ['POST', '/api/parameter/template/', { name: 'Fine', units: 'bogons' }],
      ['POST', '/api/parameter/template/', { name: 'Resistance' }],
      ['GET', '/api/parameter/template/?limit=100'],
      ['POST', '/api/part/category/parameters/', { category: 9999, template: 3402 }],
      ['POST', '/api/part/category/parameters/', { category: 3401, template: 9999 }],
      ['POST', '/api/part/category/parameters/', { category: 3401, template: 3402, x: 1 }],
      ['POST', '/api/company/', { name: 'Both', is_manufacturer: true, is_supplier: true }],
      ['GET', '/api/company/?limit=100&ordering=name'],
      ['GET', '/api/company/?name=Refusals&is_supplier=true&limit=100'],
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
      create({ batch: 'two\nlines' }),
      create({ quantity: '0' }),
      create({ quantity: '1.000001' }),
      create({ tags: ['a', 'A'] }),
      create({ location: 12999 }),
      create({ batch: '' }),
      create({ packaging: ' padded' }),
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
      patch({ ...patchAll, notes: 'n' }, ''),
      patch({ ...patchAll, purchase_price_currency: null }, ''),
      patch(patchAll),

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

  /** One case for each fault that stores a write and loses its reply, but the deferred one. */
  async function lostCases(): Promise<Record<string, LostCase>> {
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
    const orders = '/api/order/po/'
    const orderLines = '/api/order/po-line/'
    const newOrder = async (tag: string) => {
      const made = await send('POST', orders, { supplier: 3710, tags: [tag] })
      return (made.body as Json).pk as number
    }
    const [open, placed, moving, noted] = [
      await newOrder('open'),
      await newOrder('placed'),
      await newOrder('moving'),
      await newOrder('noted'),
    ]
    const flags = { merge_items: false, auto_pricing: false }
    const line = { part: 3709, quantity: 1, reference: 'lost', ...flags }
    const kept = (await send('POST', orderLines, { order: placed, ...line })).body as Json
    await send('POST', `${orders}${placed}/issue/`, {})
    const receipt = (quantity: number) => ({
      items: [{ line_item: kept.pk, quantity, location: 43, barcode: 'bi1:lost-receipt' }],
    })
    const statusOf = async (order: number) =>
      ((await send('GET', `${orders}${order}/`)).body as Json).status
    const orderNote = (title: string) => ({
      model_type: 'purchaseorder',
      model_id: noted,
      title,
      content: '<p>lost</p>',
    })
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
    const supplier = { is_manufacturer: false, is_supplier: true }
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
        '/api/company/?name=Lost%20maker&ordering=name',
        { name: 'Lost maker', ...manufacturer },
        { name: 'Held supplier', ...manufacturer },
        400,
      ),
      manufacturer_part_create_lost: create(
        makers,
        `${makers}?${MAKER_LIST}&MPN=LOST-M`,
        { part: 3700, manufacturer: 3708, MPN: 'LOST-M' },
        { part: 3700, manufacturer: 3710, MPN: 'LOST-M' },
        400,
      ),
      supplier_part_create_lost: create(
        suppliers,
        `${suppliers}?${SUPPLIER_LIST}&SKU=LOST-S`,
        { part: 3700, supplier: 3710, SKU: 'LOST-S' },
        { part: 3700, supplier: 3708, SKU: 'LOST-S' },
        400,
      ),
      parameter_update_lost: {
        write: () => send('PATCH', '/api/parameter/3706/', { data: 'new' }),
        stored: async () => ((await send('GET', '/api/parameter/3706/')).body as Json).data,
        held: 'new',
        refused: () => send('PATCH', '/api/parameter/99999/', { data: 'new' }),
        refusal: 404,
      },
      stock_note_lost: {
        write: () => send('POST', '/api/note/', noteOn(item, '<p>lost</p>')),
        stored: async () => (await notesOn(item)).map((note) => note.content),
        held: ['<p>lost</p>'],
        refused: () => send('POST', '/api/note/', { ...noteOn(item), title: 'x'.repeat(101) }),
        refusal: 400,
      },
      order_create_lost: create(
        orders,
        `${orders}?tag_name=lost-order`,
        { supplier: 3710, tags: ['lost-order'] },
        { supplier: 3708, tags: ['lost-order'] },
        400,
      ),
      order_line_create_lost: create(
        orderLines,
        `${orderLines}?order=${open}`,
        { order: open, ...line },
        { order: open, ...line, quantity: 0 },
        400,
      ),
      order_issue_lost: {
        write: () => send('POST', `${orders}${moving}/issue/`, {}),
        stored: () => statusOf(moving),
        held: 20,
        refused: () => send('POST', `${orders}${placed}/issue/`, {}),
        refusal: 400,
      },
      order_receive_lost: {
        write: () => send('POST', `${orders}${placed}/receive/`, receipt(1)),
        stored: async () =>
          ((await send('GET', `${orderLines}?order=${placed}&limit=1`)).body as { results: Json[] })
            .results[0]!.received,
        held: 1,
        refused: () => send('POST', `${orders}${placed}/receive/`, receipt(0)),
        refusal: 400,
      },
      // After the issue above, which leaves this order placed.
      order_complete_lost: {
        write: () => send('POST', `${orders}${moving}/complete/`, {}),
        stored: () => statusOf(moving),
        held: 30,
        refused: () => send('POST', `${orders}${open}/complete/`, {}),
        refusal: 400,
      },
      order_note_lost: {
        write: () => send('POST', '/api/note/', orderNote('Order notes')),
        stored: async () => (await fake.notes('purchaseorder')).map((note) => note.model_id),
        held: [noted],
        refused: () => send('POST', '/api/note/', orderNote('x'.repeat(101))),
        refusal: 400,
      },
      stock_tags_lost: {
        write: () => send('PATCH', `/api/stock/${item}/?tags=true`, { tags: ['lost-tag'] }),
        stored: () => tagsOf(item),
        held: ['lost-tag'],
        refused: () => send('PATCH', '/api/stock/99999/?tags=true', { tags: ['lost-tag'] }),
        refusal: 404,
      },
      part_drop_response: create(
        '/api/part/?tags=true',
        '/api/part/?search=Lost%20made&ordering=name',
        { name: 'Lost made', category: 81, tags: [], copy_category_parameters: false },
        { name: 'Lost Part', category: 81, tags: [], copy_category_parameters: false },
        400,
      ),
      part_image_drop: {
        write: () => sendForm('PATCH', '/api/part/3700/', imageForm(PNG)),
        stored: async () => {
          const { image } = (await send('GET', '/api/part/3700/')).body as Json
          return (await download(String(image))).bytes
        },
        held: PNG,
        refused: () => sendForm('PATCH', '/api/part/8999/', imageForm(PNG)),
        refusal: 404,
      },
      parameter_fill_drop: create(
        '/api/parameter/',
        '/api/parameter/?model_type=part&model_id=3711&ordering=template',
        { model_type: 'part', model_id: 3711, template: 3704, data: 'made' },
        { model_type: 'part', model_id: 3700, template: 3704, data: 'made' },
        501,
      ),
      record_drop_response: create(
        '/api/company/',
        '/api/company/?name=Lost%20seller&ordering=name',
        { name: 'Lost seller', description: '', ...supplier },
        { name: 'Held supplier', description: '', ...supplier },
        400,
      ),
      attachment_drop_part: attachment('part', 3700),
      attachment_drop_stockitem: attachment('stockitem', item),
      attachment_drop_manufacturerpart: attachment('manufacturerpart', 3707),
      attachment_drop_supplierpart: attachment('supplierpart', 3709),
      attachment_drop_company: attachment('company', 3710),
      attachment_drop_purchaseorder: attachment('purchaseorder', noted),
    }
  }

  test('faults: a lost reply follows a stored write, and never a refused one', async () => {
    const cases = await lostCases()
    const known = Object.keys(LOST_REPLIES).filter((fault) => fault !== 'stock_tags_deferred')
    assert.deepEqual(
      known.filter((fault) => !cases[fault]),
      [],
    )
    for (const [fault, { write, stored, held, refused, refusal }] of Object.entries(cases)) {
      const answered = await refused()
      assert.strictEqual(answered.status, refusal, fault)
      await fake.fault(fault)
      assert.deepEqual(await refused(), answered, fault)
      await lost(fault, write)
      assert.deepEqual(await stored(), held, fault)
    }
    await fake.fault('stock_tags_deferred')
    assert.strictEqual((await cases.stock_tags_lost!.refused()).status, 404)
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
      const earlier = await inventoryFake(other.pool, 0, false, true, true, behaviour)
      const faults = [
        ...Object.keys(LOST_REPLIES).filter((fault) => /_(lost|deferred)$/.test(fault)),
        'attachment_drop_part',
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
        { pk: 3951, model_type: 'part', model_id: 3941, template: 9999, data: 'x' },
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
        { pk: 3949, name: 'Checked gain', units: 'dB' },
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
      part({ component: null }),
      part({ description: null }),
      part({ name: 'x'.repeat(101) }),
      part({ description: 'x'.repeat(251) }),
      part({ tags: ['a', 'A'] }),
      part({ name: '\ud800' }),
      part({ name: 'CHECKED' }),
      ['POST', '/api/part/?tags=false', part({})[2]],
      ['POST', '/api/part/', []],
      maker({ MPN: 'x'.repeat(101) }),
      maker({ MPN: null }),
      maker({ manufacturer: 9999 }),
      maker({ link: 'https://example.invalid' }),
      ['POST', '/api/company/part/manufacturer/', { part: 3940, manufacturer: 3943 }],
      supplier({ SKU: 'x'.repeat(101) }),
      supplier({ manufacturer_part: 3942 }),
      supplier({ manufacturer_part: null }),
      ['POST', '/api/company/part/', { part: 3940, supplier: 3944 }],
      parameter({ template: 9999 }),
      parameter({ data: '' }),
      parameter({ data: 'x'.repeat(501) }),
      parameter({ model_id: 2147483648 }),
      parameter({ model_type: 'company' }),
      parameter({ note: 'x' }),
      parameter({ template: 3946, data: '1 V' }),
      parameter({ template: 3946, data: '1 bananas' }),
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
      company({ description: null }),
      location({ description: null }),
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
    // A related record InvenTree doesn't have, a company without the role and a value outside the
    // template's choices are refused in words read from its source.
    for (const [method, path, body] of [
      maker({ part: 99999 }),
      maker({ manufacturer: 3944 }),
      supplier({ supplier: 3943 }),
      parameter({ template: 3948, data: 'Industrial' }),
      location({ parent: 12999 }),
    ]) {
      assert.strictEqual((await send(method, path, body)).status, 400, path)
    }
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
    const gone = await sendForm('PATCH', '/api/part/3941/', imageForm(PNG))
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
      const flags = path.includes('manufacturer') ? MAKER_LIST : SUPPLIER_LIST
      const listed = await send('GET', `${path}?${flags}&part=${part}&limit=100`)
      const [row] = (listed.body as { results: Json[] }).results
      assert.deepEqual(row!.part_detail, described, path)
    }
    await fake.seedMatch({
      manufacturerParts: [
        { pk: 3961, part: 3962, mpn: 'U', manufacturer: 3960, manufacturer_name: 'Describer' },
      ],
    })
    await refuses([['GET', `/api/company/part/manufacturer/?${MAKER_LIST}&part=3962&limit=100`]])
  })

  test('two requests for one unique record store it once, and two uploads both', async () => {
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
        // Both are stored, the second under another name.
        ...(round === 0 ? [[twice(upload), 201] as const] : []),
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
        headers: {
          authorization: `Token ${FAKE_WRITER_TOKEN}`,
          'content-type': 'application/json',
        },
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

  test('a template with known units takes a value in them, with a prefix where they have one', async () => {
    const taken: [string, string[]][] = [
      ['V', ['5', '-2.5', '3.3 V', '3.3V', '120 mV', '5 k']],
      ['ohm', ['10 kΩ', '10k', '4.7 ohm']],
      ['m', ['5 m', '5 mm']],
      ['mm', ['5 mm']],
      ['°C', ['-55 °C']],
      ['V/µs', ['13 V/µs']],
    ]
    const refused: [string, string[]][] = [
      ['V', ['5 A', '5 volts', '±20', '3 to 5 V', '5 kkV']],
      ['ohm', ['4k7']],
      ['mm', ['5 mmm', '5k']],
    ]
    const made = new Map<string, unknown>()
    for (const [units] of taken) {
      const template = { name: `In ${units}`, units }
      const reply = await send('POST', '/api/parameter/template/', template)
      assert.strictEqual(reply.status, 201, JSON.stringify(reply.body))
      made.set(units, (reply.body as Json).pk)
    }
    let part = 3850
    const parameter = (units: string, data: string) => {
      part += 1
      const body = { model_type: 'part', model_id: part, template: made.get(units), data }
      return ['POST', '/api/parameter/', body] as const
    }
    for (const [units, values] of taken) {
      for (const value of values) {
        const reply = await send(...parameter(units, value))
        assert.deepEqual([reply.status, (reply.body as Json).data], [201, value], units)
      }
    }
    await refuses(refused.flatMap(([units, values]) => values.map((v) => parameter(units, v))))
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

  test('faults: every list can miscount its rows or repeat one', async () => {
    const both = <T>(record: (pk: number, name: string) => T, first: number) => [
      record(first, 'a'),
      record(first + 1, 'b'),
    ]
    const maker = { manufacturer: 4506, manufacturer_name: 'M', part: 4510 }
    const seller = { supplier: 4506, supplier_name: 'M', part: 4510 }
    const attached = (model_type: string, first: number) =>
      both((pk) => ({ pk, model_type, model_id: 4510 }), first)
    await fake.seedMatch({
      categories: [
        { pk: 4501, name: 'Miscounted' },
        ...both((pk, name) => ({ pk, name, parent: 4501 }), 4502),
      ],
      categoryParameters: both((pk) => ({ pk, category: 4501, template: pk }), 4504),
      parts: both((pk, name) => ({ pk, name: `Miscounted ${name}` }), 4510),
      parameters: both(
        (pk) => ({ pk, model_type: 'part', model_id: 4510, template: pk, data: 'x' }),
        4504,
      ),
      manufacturerParts: both((pk, mpn) => ({ pk, mpn, ...maker }), 4512),
      supplierParts: both((pk, sku) => ({ pk, sku, ...seller }), 4514),
      stock: both((pk) => ({ pk, part: 4510, quantity: '1' }), 4516),
      attachments: [
        ...attached('part', 4518),
        ...attached('manufacturerpart', 4520),
        ...attached('stockitem', 4522),
      ],
    })
    const roles = { is_manufacturer: true, is_supplier: true }
    await fake.seedCatalogue({
      templates: both((pk) => ({ pk, name: 'Miscounted' }), 4504),
      companies: both((pk) => ({ pk, name: 'Miscounted', email: `${pk}`, ...roles }), 4506),
    })
    const stock = 'include_variants=false&part_detail=true&ordering=part'
    const on = 'model_id=4510&ordering=upload_date'
    const [placed] = [
      await send('POST', '/api/stock/location/', place('Miscounted a')),
      await send('POST', '/api/stock/location/', place('Miscounted b')),
    ]
    const order = { supplier: 4506, supplier_reference: 'Miscounted' }
    const made = both(() => send('POST', '/api/order/po/', order), 0)
    const orders = [await made[0]!, await made[1]!].map(({ body }) => Number((body as Json).pk))
    const line = { order: orders[0], part: 4514, quantity: 1, reference: 'x' }
    const flags = { merge_items: false, auto_pricing: false }
    const [firstLine] = [
      await send('POST', '/api/order/po-line/', { ...line, ...flags }),
      await send('POST', '/api/order/po-line/', { ...line, ...flags }),
    ]
    await fake.holdTag('Miscounted a')
    await fake.holdTag('Miscounted b')
    const tag = await send('GET', '/api/tag/?search=Miscounted&ordering=name&limit=1')
    /** Each list's first PK, or both where the later one is listed first. */
    const cases: Record<string, number | [number, number]> = {
      '/api/order/po/?supplier=4506&search=Miscounted': [Math.max(...orders), Math.min(...orders)],
      [`/api/order/po-line/?order=${orders[0]}`]: Number((firstLine.body as Json).pk),
      '/api/stock/location/?ordering=name&search=Miscounted': Number((placed.body as Json).pk),
      '/api/company/?is_supplier=true&ordering=name&search=Miscounted': 4506,
      '/api/tag/?ordering=name&search=Miscounted': Number(
        ((tag.body as Json).results as Json[])[0]!.pk,
      ),
      '/api/part/?ordering=name&search=Miscounted': 4510,
      '/api/part/category/?parent=4501&ordering=name': 4502,
      '/api/part/category/parameters/?category=4501': 4504,
      '/api/parameter/template/?name=Miscounted': 4504,
      '/api/parameter/?model_type=part&model_id=4510&ordering=template': 4504,
      '/api/company/?name=Miscounted&ordering=name': 4506,
      [`/api/company/part/manufacturer/?${MAKER_LIST}&part=4510`]: 4512,
      [`/api/company/part/?${SUPPLIER_LIST}&part=4510`]: 4514,
      [`/api/stock/?${stock}&part=4510`]: 4516,
      [`/api/attachment/?model_type=part&${on}`]: 4518,
      [`/api/attachment/?model_type=manufacturerpart&${on}`]: 4520,
      [`/api/attachment/?model_type=stockitem&${on}`]: 4522,
    }
    const pathOf = (path: string) => path.split('?')[0]!
    for (const row of FRONT_DOOR.filter((each) => each.method === 'GET' && each.query)) {
      const tested = Object.keys(cases).some((path) => row.path.test(pathOf(path)))
      // A detail read takes a query too, `?tags=true`.
      assert.ok(tested || row.path.source.includes('[1-9]'), String(row.path))
    }
    for (const [path, listedFirst] of Object.entries(cases)) {
      const [first, second] =
        typeof listedFirst === 'number' ? [listedFirst, listedFirst + 1] : listedFirst
      const listed = async (fault: string, limit = 100) => {
        await fake.fault(fault)
        const page = (await send('GET', `${path}&limit=${limit}`)).body as Json
        const pks = (page.results as Json[]).map((row) => row.pk)
        return { count: page.count, more: page.next !== null, pks }
      }
      const rows = { count: 2, more: false, pks: [first, second] }
      assert.deepEqual(await listed('none'), rows, path)
      assert.deepEqual(await listed('list_count_ahead'), { ...rows, count: 3 }, path)
      assert.deepEqual(await listed('list_count_ahead', 2), { ...rows, count: 3, more: true }, path)
      assert.deepEqual(await listed('list_duplicate_first'), { ...rows, pks: [first, first] }, path)
    }
    // The connection probe's one Part has neither.
    for (const fault of ['list_count_ahead', 'list_duplicate_first']) {
      await fake.fault(fault)
      const probe = (await send('GET', '/api/part/?limit=1')).body as Json
      assert.strictEqual(probe.count, 1)
    }
    await fake.fault('none')
  })

  test('a list filter that names no such record is refused, not answered with no rows', async () => {
    await fake.seedMatch({
      parts: [{ pk: 4601, name: 'Doomed' }],
      categories: [
        { pk: 4602, name: 'Holds a link' },
        { pk: 4603, name: 'Holds none' },
        { pk: 4608, name: 'Child of an unseeded one', parent: 4698 },
      ],
      categoryParameters: [
        { pk: 4604, category: 4602, template: 4605 },
        { pk: 4609, category: 4698, template: 4605 },
      ],
    })
    const company = (pk: number, is_manufacturer: boolean) => ({
      pk,
      name: `Role ${pk}`,
      is_manufacturer,
      is_supplier: !is_manufacturer,
    })
    await fake.seedCatalogue({ companies: [company(4606, true), company(4607, false)] })
    const lists: [string, string[]][] = [
      [`/api/company/part/manufacturer/?${MAKER_LIST}`, ['part', 'manufacturer']],
      [`/api/company/part/?${SUPPLIER_LIST}`, ['part', 'supplier']],
      ['/api/stock/?include_variants=false&part_detail=true&ordering=part', ['part']],
    ]
    const get = (list: string, filters: string) => send('GET', `${list}&${filters}&limit=100`)
    const none = { status: 200, body: { count: 0, next: null, previous: null, results: [] } }
    const wording = ['Select a valid choice. That choice is not one of the available choices.']
    const refusal = (...names: string[]) => ({
      status: 400,
      body: Object.fromEntries(names.map((name) => [name, wording])),
    })
    for (const [list] of lists) {
      assert.deepEqual(await get(list, 'part=4601'), none, list)
      // No test seeded this one, but its PK is below those a create gives out.
      assert.deepEqual(await get(list, 'part=4699'), none, list)
    }
    await fake.deletePart('4601')
    for (const [list] of lists) {
      assert.deepEqual(await get(list, 'part=4601'), refusal('part'), list)
      assert.deepEqual(await get(list, 'part=8999'), refusal('part'), list)
    }
    const make = async (name: string, more: Json) =>
      Number(((await send('POST', '/api/company/', { name, ...more })).body as Json).pk)
    const maker = await make('Made maker', { is_manufacturer: true, is_supplier: false })
    const sold = { description: 'Sells', is_supplier: true, is_manufacturer: false }
    const seller = await make('Made seller', sold)
    // 601 and 602 are unseeded companies whose detail reads give them one role each.
    for (const [role, right, wrong] of [
      ['manufacturer', [4606, 601, maker], [4607, 602, seller, 12999]],
      ['supplier', [4607, 602, seller], [4606, 601, maker, 12999]],
    ] as const) {
      const [list] = lists.find(([, filters]) => filters.includes(role))!
      for (const pk of right) {
        assert.deepEqual(await get(list, `${role}=${pk}`), none, `${role} ${pk}`)
      }
      for (const pk of wrong) {
        assert.deepEqual(await get(list, `${role}=${pk}`), refusal(role), `${role} ${pk}`)
      }
      const both = await get(list, `${role}=${wrong[0]}&part=4601`)
      assert.deepEqual(both, refusal(role, 'part'))
    }
    const categories = '/api/part/category/?ordering=name'
    assert.deepEqual(await get(categories, 'parent=4603'), none)
    assert.deepEqual(await get(categories, 'parent=14999'), refusal('parent'))
    // A link list isn't filtered by a category InvenTree doesn't have, so it holds every link.
    const linked = async (category: number) => {
      const page = await send(
        'GET',
        `/api/part/category/parameters/?category=${category}&limit=100`,
      )
      return (page.body as { results: Json[] }).results.map((row) => row.pk)
    }
    assert.deepEqual(await linked(4602), [4604])
    assert.deepEqual(await linked(4603), [])
    assert.deepEqual(await linked(4608), [4609])
    assert.deepEqual(await linked(4699), [])
    assert.ok((await linked(14999)).includes(4604))
    // A list by model and PK never looks its record up.
    for (const list of [
      '/api/parameter/?model_type=part&ordering=template',
      '/api/attachment/?model_type=part&ordering=upload_date',
    ]) {
      assert.deepEqual(await get(list, 'model_id=8999'), none, list)
    }
  })

  test('faults: the /5 lists and stored catalogue records can be unavailable', async () => {
    await fake.fault('read_unavailable')
    for (const path of [
      '/api/part/category/?top_level=true&ordering=name&limit=100',
      '/api/parameter/template/?name=x&limit=100',
      '/api/company/?name=x&ordering=name&limit=100',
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
    const fourth = await inventoryFake(other.pool, 0, false, true, true, 'inventree-1.5.0')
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
        ['POST', '/api/note/', noteOn(7101)],
        ['GET', '/api/note/1/'],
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

  test('a Part, parameter, company part and location read back as they were created', async () => {
    await fake.seedMatch({ categories: [{ pk: 4001, name: 'Replayed' }] })
    await fake.seedCatalogue({
      templates: [{ pk: 4002, name: 'Replayed' }],
      companies: [
        { pk: 4003, name: 'Replayed maker', is_manufacturer: true, is_supplier: false },
        { pk: 4004, name: 'Replayed seller', is_manufacturer: false, is_supplier: true },
      ],
    })
    // PKs are sent as the app sends them, as text, and read back as numbers.
    const create = async (
      path: string,
      body: Json,
      fields: string[],
      expected: Json,
      writeOnly: string[] = [],
      readOnly: Json = {},
    ) => {
      const created = await send('POST', path, body)
      assert.strictEqual(created.status, 201, JSON.stringify(created.body))
      const pk = (created.body as Json).pk as number
      assert.strictEqual(typeof pk, 'number', path)
      const reply = { pk, ...expected }
      assert.deepEqual(created.body, reply)
      assert.deepEqual(Object.keys(reply).sort(), [...fields].sort(), path)
      const [collection, query = ''] = path.split('?')
      const read = await send('GET', `${collection}${pk}/${query && `?${query}`}`)
      assert.deepEqual(read, { status: 200, body: { ...without(reply, writeOnly), ...readOnly } })
      return { pk, reply, path: `${collection}${pk}/` }
    }
    const listed = async (query: string) =>
      ((await send('GET', `${query}&limit=100&offset=0`)).body as { results: Json[] }).results

    // `part_read.json`: a Part read by PK also says whether it is locked, purchaseable and virtual.
    const detail = { locked: false, purchaseable: true, virtual: false }
    const part = await create(
      '/api/part/?tags=true',
      {
        name: 'Replayed part',
        description: 'Described',
        category: '4001',
        tags: ['replayed'],
        copy_category_parameters: false,
      },
      [...PART_FIELDS, 'variant_of', 'tags'],
      {
        name: 'Replayed part',
        IPN: '',
        description: 'Described',
        category: 4001,
        image: null,
        active: true,
        variant_of: null,
        tags: ['replayed'],
      },
      [],
      detail,
    )
    const untagged = without(part.reply, ['tags'])
    assert.deepEqual((await send('GET', part.path)).body, { ...untagged, ...detail })
    assert.deepEqual(await listed('/api/part/?search=Replayed%20part&ordering=name'), [untagged])
    for (const [file, type] of [
      [PNG, 'image/png'],
      [JPEG, 'image/jpeg'],
    ] as const) {
      const patched = await sendForm('PATCH', part.path, imageForm(file))
      const image = String((patched.body as Json).image)
      assert.deepEqual(patched, { status: 200, body: { ...part.reply, ...detail, image } })
      assert.deepEqual((await send('GET', part.path)).body, { ...untagged, ...detail, image })
      assert.deepEqual(await download(image), { type, bytes: file })
    }

    const parameter = await create(
      '/api/parameter/',
      { model_type: 'part', model_id: String(part.pk), template: '4002', data: '5%' },
      PARAMETER_FIELDS,
      {
        template: 4002,
        model_type: 'part.part',
        model_id: part.pk,
        data: '5%',
        template_detail: {
          ...((caseNamed('parameter_create').response.body as Json).template_detail as Json),
          pk: 4002,
          name: 'Replayed',
          units: '',
        },
      },
    )
    const filled = { status: 200, body: { ...parameter.reply, data: '1%' } }
    assert.deepEqual(await send('PATCH', parameter.path, { data: '1%' }), filled)
    assert.deepEqual(await send('GET', parameter.path), filled)

    // `supplier_part_create.json`: every reply also gives its pack.
    const unpacked = { pack_quantity_native: 1, packaging: null }
    const maker = await create(
      '/api/company/part/manufacturer/',
      { part: String(part.pk), manufacturer: '4003', MPN: 'REPLAYED-M' },
      MANUFACTURER_PART_FIELDS,
      { part: part.pk, manufacturer: 4003, MPN: 'REPLAYED-M' },
    )
    await create(
      '/api/company/part/',
      {
        part: String(part.pk),
        supplier: '4004',
        SKU: 'REPLAYED-S',
        manufacturer_part: String(maker.pk),
      },
      SUPPLIER_PART_FIELDS,
      {
        part: part.pk,
        supplier: 4004,
        SKU: 'REPLAYED-S',
        manufacturer_part: maker.pk,
        ...unpacked,
      },
    )
    await create(
      '/api/company/part/',
      { part: String(part.pk), supplier: '4004', SKU: 'REPLAYED-ALONE' },
      SUPPLIER_PART_FIELDS,
      {
        part: part.pk,
        supplier: 4004,
        SKU: 'REPLAYED-ALONE',
        manufacturer_part: null,
        ...unpacked,
      },
    )
    // `location_create.json`, in a location of the recorded name.
    const locations = '/api/stock/location/'
    const bench = Number(((await send('POST', locations, place('Bench'))).body as Json).pk)
    const recorded = caseNamed('location_create')
    const { pk: _pk, path, ...made } = recorded.response.body as Json & { path: Json[] }
    const sent = { ...(recorded.request.body as Json), parent: String(bench) }
    const written = ['path', 'parameters', 'tags']
    const next = bench + 1
    const pks = [bench, next]
    const expected = {
      ...made,
      parent: bench,
      path: path.map((step, index) => ({ ...step, pk: pks[index] })),
    }
    const fields = Object.keys(recorded.response.body as Json)
    assert.strictEqual((await create(locations, sent, fields, expected, written)).pk, next)
    await refuses([['POST', locations, sent]])
  })

  test('a deleted location, company or company part is gone, and nothing new may name it', async () => {
    await fake.seedCatalogue({
      companies: [
        { pk: 4103, name: 'Deleting maker', is_manufacturer: true, is_supplier: false },
        { pk: 4104, name: 'Deleting seller', is_manufacturer: false, is_supplier: true },
      ],
    })
    await fake.seedMatch({ parts: [{ pk: 4113, name: 'Losing its records' }] })
    const made = async (path: string, body: Json) => {
      const reply = await send('POST', path, body)
      assert.strictEqual(reply.status, 201, JSON.stringify(reply.body))
      return String((Array.isArray(reply.body) ? reply.body[0] : (reply.body as Json)).pk)
    }
    const read = async (path: string) => (await send('GET', path)).body as Json
    const missing = (model: string) => ({
      status: 404,
      body: { detail: `No ${model} matches the given query.` },
    })
    const refusal = (field: string, pk: string) => ({
      status: 400,
      body: { [field]: [`Invalid pk "${pk}" - object does not exist.`] },
    })

    const location = { name: 'Emptied', description: '', parent: '4143' }
    const outer = await made('/api/stock/location/', location)
    const inner = await made('/api/stock/location/', { ...location, parent: outer })
    const item = await made('/api/stock/', { ...STOCK_BODY, location: Number(outer) })
    await fake.deleteOwnRecord('location', outer)
    assert.deepEqual(await send('GET', `/api/stock/location/${outer}/`), missing('StockLocation'))
    // What it held moves to its parent, whose PK stays a number.
    assert.strictEqual((await read(`/api/stock/location/${inner}/`)).parent, 4143)
    assert.strictEqual((await read(`/api/stock/${item}/`)).location, 4143)
    // A location no test seeded reads as existing until it is deleted.
    await fake.deleteOwnRecord('location', '4143')
    assert.deepEqual(await send('GET', '/api/stock/location/4143/'), missing('StockLocation'))
    assert.strictEqual((await read(`/api/stock/location/${inner}/`)).parent, null)
    assert.deepEqual(
      await send('POST', '/api/stock/', { ...STOCK_BODY, location: 4143 }),
      refusal('location', '4143'),
    )
    assert.deepEqual(
      await send('POST', '/api/stock/location/', { ...location, name: 'Orphaned' }),
      refusal('parent', '4143'),
    )

    const seller = { name: 'Leaving seller', description: '', is_supplier: true }
    const company = await made('/api/company/', { ...seller, is_manufacturer: false })
    await fake.deleteOwnRecord('company', company)
    assert.deepEqual(await send('GET', `/api/company/${company}/`), missing('Company'))

    const makerPart = { part: '4113', manufacturer: '4103', MPN: 'GONE-M' }
    const maker = await made('/api/company/part/manufacturer/', makerPart)
    const supplierPart = { part: '4113', supplier: '4104', SKU: 'GONE-S', manufacturer_part: maker }
    const supplier = await made('/api/company/part/', supplierPart)
    await fake.deleteOwnRecord('manufacturer', maker)
    assert.deepEqual(
      await send('GET', `/api/company/part/manufacturer/${maker}/`),
      missing('ManufacturerPart'),
    )
    assert.deepEqual(await send('GET', `/api/company/part/${supplier}/`), missing('SupplierPart'))
    assert.deepEqual(
      await send('POST', '/api/company/part/', supplierPart),
      refusal('manufacturer_part', maker),
    )
    await fake.deletePart('4113')
    for (const [path, body] of [
      ['/api/company/part/manufacturer/', makerPart],
      ['/api/company/part/', { part: '4113', supplier: '4104', SKU: 'GONE-S' }],
    ] as const) {
      assert.deepEqual(await send('POST', path, body), refusal('part', '4113'))
    }
  })

  test('a deleted manufacturer part’s files are still listed, and it takes more', async () => {
    await fake.seedCatalogue({
      companies: [{ pk: 4153, name: 'Filed maker', is_manufacturer: true, is_supplier: false }],
    })
    const file = (pk: string, filename: string) =>
      sendAttachment(
        { model_type: 'manufacturerpart', model_id: pk, comment: 'Datasheet' },
        filename,
        'application/pdf',
        Buffer.from('x'),
      )
    const listed = async (pk: string) => {
      const on = `model_type=manufacturerpart&model_id=${pk}&ordering=upload_date&limit=100&offset=0`
      const reply = await send('GET', `/api/attachment/?${on}`)
      const { results } = reply.body as { results: { filename: string }[] }
      return { status: reply.status, files: results.map((row) => row.filename) }
    }
    for (const [part, cascaded] of [
      [4154, false],
      [4155, true],
    ] as const) {
      await fake.seedMatch({ parts: [{ pk: part, name: `Filed ${part}` }] })
      const sent = { part: String(part), manufacturer: '4153', MPN: 'FILED' }
      const made = (await send('POST', '/api/company/part/manufacturer/', sent)).body as Json
      const pk = String(made.pk)
      assert.strictEqual((await file(pk, 'before.pdf')).status, 201)
      await (cascaded ? fake.deletePart(String(part)) : fake.deleteOwnRecord('manufacturer', pk))
      assert.deepEqual(await listed(pk), { status: 200, files: cascaded ? ['before.pdf'] : [] })
      assert.strictEqual((await file(pk, 'after.pdf')).status, 201)
      assert.include((await listed(pk)).files, 'after.pdf')
    }
  })

  test('faults: a refused upload may be stored all the same', async () => {
    const comment = 'Datasheet'
    const send400 = async (fault: string) => {
      await fake.fault(fault)
      const target = { model_type: 'company', model_id: '4156', comment }
      const reply = await sendAttachment(
        target,
        `${fault}.pdf`.replaceAll('_', '-'),
        'application/pdf',
        Buffer.from('x'),
      )
      await fake.fault('none')
      return reply
    }
    await fake.seedCatalogue({
      companies: [{ pk: 4156, name: 'Refusing', is_manufacturer: true, is_supplier: false }],
    })
    const refused = { status: 400, body: { non_field_errors: ['Not allowed'] } }
    const rows = async () =>
      (
        await db.pool.query<{ filename: string }>(
          "SELECT filename FROM fake_part_attachment WHERE model_type = 'company' AND part = '4156'",
        )
      ).rows.map((row) => row.filename)
    assert.deepEqual(await send400('attachment_refused_company'), refused)
    assert.isEmpty(await rows())
    assert.deepEqual(await send400('attachment_refused_kept_company'), refused)
    assert.deepEqual(await rows(), ['attachment-refused-kept-company.pdf'])
    assert.strictEqual((await send400('attachment_refused_part')).status, 201)
  })

  test('faults: a manufacturer or supplier part’s reply can hold its PK alone', async () => {
    await fake.seedCatalogue({
      companies: [
        { pk: 4203, name: 'Terse maker', is_manufacturer: true, is_supplier: false },
        { pk: 4204, name: 'Terse seller', is_manufacturer: false, is_supplier: true },
      ],
    })
    await fake.seedMatch({ parts: [{ pk: 4213, name: 'Tersely answered' }] })
    for (const [family, path, body] of [
      ['manufacturer', '/api/company/part/manufacturer/', { manufacturer: '4203', MPN: 'T-M' }],
      ['supplier', '/api/company/part/', { supplier: '4204', SKU: 'T-S' }],
    ] as const) {
      await fake.fault(`${family}_malformed`)
      const reply = await send('POST', path, { ...body, part: '4213' })
      await fake.fault('none')
      assert.deepEqual([reply.status, Object.keys(reply.body as Json)], [201, ['pk']])
      const stored = await send('GET', `${path}${(reply.body as Json).pk}/`)
      assert.strictEqual(stored.status, 200)
    }
  })

  test('a supplier company reads back in the recorded shape, with or without a logo', async () => {
    const recorded = caseNamed('manufacturer_create').response.body as Json
    const roles = { is_supplier: true, is_manufacturer: false }
    const plain = { name: 'Seller', description: 'Sells', ...roles }
    const logo = { name: 'Seller with logo', description: '', ...roles }
    const form = imageForm(PNG, { ...logo, is_supplier: 'true', is_manufacturer: 'false' })
    for (const [body, reply] of [
      [plain, await send('POST', '/api/company/', plain)],
      [logo, await sendForm('POST', '/api/company/', form)],
    ] as const) {
      const { pk, image } = reply.body as Json
      assert.deepEqual(reply, { status: 201, body: { ...recorded, ...body, pk, image } })
      assert.strictEqual(typeof pk, 'number')
      assert.strictEqual(typeof image, body === logo ? 'string' : 'object')
      const read = await send('GET', `/api/company/${String(pk)}/`)
      const listed = { ...readShape('company_list_by_name', {}), ...body, pk, image }
      assert.deepEqual(read, { status: 200, body: listed })
    }
  })

  test('a write answers optional fields that a plain read leaves out', async () => {
    await fake.seedCatalogue({
      templates: [{ pk: 4401, name: 'Optional' }],
      companies: [{ pk: 4402, name: 'Optional both', is_manufacturer: true, is_supplier: true }],
    })
    const { pk: part } = await createPart()
    const item = await createItem({ part })
    const category = (await send('POST', '/api/part/category/', { name: 'Optional' })).body as Json
    const parameter = { model_type: 'part', model_id: part, template: 4401, data: 'a' }
    const maker = { name: 'Optional maker', is_manufacturer: true, is_supplier: false }
    const target = { model_type: 'part', model_id: String(part), comment: 'c' }
    const details = sequenceNamed('sequence_stock_patch_details').steps[1]!.request.body
    const created = (path: string, body: Json) =>
      [path, () => send('POST', path, body)] as [string, () => Promise<Reply>]
    const locations = '/api/stock/location/'
    // The optional fields of 1.5.0's serialisers that the fake answers, where a read lacks them.
    const writes: [[string, () => Promise<Reply>], string[]][] = [
      [created('/api/part/category/', { name: 'Optional too' }), ['parameters', 'path']],
      [created('/api/company/', maker), ['parameters', 'primary_address', 'tags']],
      [created('/api/parameter/template/', { name: 'Optional too' }), []],
      [created('/api/part/category/parameters/', { category: category.pk, template: 4401 }), []],
      [created('/api/parameter/', parameter), []],
      [created('/api/company/part/manufacturer/', { part, manufacturer: 4402, MPN: 'O' }), []],
      [created('/api/company/part/', { part, supplier: 4402, SKU: 'O' }), []],
      [
        [locations, () => send('POST', locations, place('Optional'))],
        ['parameters', 'path', 'tags'],
      ],
      [created('/api/stock/', { ...STOCK_BODY, part }), ['tags', 'tests']],
      [
        ['/api/stock/', () => send('PATCH', `/api/stock/${item}/`, { tags: ['o'] })],
        ['tags', 'tests'],
      ],
      [
        ['/api/stock/', () => send('PATCH', `/api/stock/${item}/`, details)],
        ['tags', 'tests'],
      ],
      [['/api/part/', () => sendForm('PATCH', `/api/part/${part}/`, imageForm(PNG))], ['tags']],
      [
        [
          '/api/attachment/',
          () => sendAttachment(target, 'o.pdf', 'application/pdf', Buffer.from('o')),
        ],
        ['tags'],
      ],
    ]
    for (const [[path, request], optional] of writes) {
      const { status, body } = await request()
      assert.ok([200, 201].includes(status), `${status} ${path}`)
      const written = (Array.isArray(body) ? body[0] : body) as Json
      const read = (await send('GET', `${path}${String(written.pk)}/`)).body as Json
      const missing = (from: Json, other: Json) =>
        Object.keys(from).filter((name) => !(name in other))
      // `part_count` is null in a create's reply, and a count the fake leaves out of a read's.
      const left = missing(written, read).filter((name) => name !== 'part_count')
      assert.deepEqual(left.sort(), optional, path)
      const added = missing(read, written)
      assert.deepEqual(added, [], path)
    }
  })

  test('a list orders and filters the run’s records among the seeded ones', async () => {
    await fake.seedCatalogue({
      templates: [
        { pk: 4101, name: 'Listed first' },
        { pk: 4102, name: 'Listed second' },
      ],
    })
    await fake.seedMatch({
      parts: [
        { pk: 4103, name: 'Listed stock' },
        { pk: 4107, name: 'A listed stock' },
      ],
      parameters: [{ pk: 4104, model_type: 'part', model_id: 4103, template: 4102, data: 'b' }],
      stock: [
        { pk: 4105, part: 4103, quantity: '1', batch: 'B0' },
        { pk: 4108, part: 4107, quantity: '1', batch: 'B2' },
        { pk: 4109, part: 4103, quantity: '1', batch: 'B2' },
      ],
      attachments: [{ pk: 4106, model_type: 'part', model_id: 4103 }],
    })
    const parameter = { model_type: 'part', model_id: 4103, template: 4101, data: 'a' }
    const made = (await send('POST', '/api/parameter/', parameter)).body as Json
    const pks = async (path: string) => {
      const page = (await send('GET', `${path}&limit=100`)).body as { results: Json[] }
      return page.results.map((row) => row.pk)
    }
    assert.deepEqual(await pks('/api/parameter/?model_type=part&model_id=4103&ordering=template'), [
      made.pk,
      4104,
    ])
    const item = await createItem({ part: 4103, batch: 'B1' })
    await send('PATCH', `/api/stock/${item}/?tags=true`, { tags: [NSN_TAG] })
    const stock = '/api/stock/?include_variants=false&part_detail=true&ordering=part'
    assert.deepEqual(await pks(`${stock}&part=4103`), [4105, 4109, item])
    // By the Part's name, not its PK.
    assert.deepEqual(await pks(`${stock}&batch=B2`), [4108, 4109])
    assert.deepEqual(await pks(`${stock}&part=4103&batch=B1`), [item])
    assert.deepEqual(await pks(`${stock}&part=4103&tags__name=${NSN_TAG}`), [item])
    // Match's seeds hold too little for these details.
    await refuses([
      ['GET', '/api/stock/4105/'],
      ['GET', '/api/attachment/4106/'],
    ])
  })

  test('a catalogue search finds each name that holds its words, in any case', async () => {
    await fake.seedMatch({
      categories: [
        { pk: 4201, name: 'Search tree' },
        { pk: 4202, name: 'Fine memory', parent: 4201 },
        { pk: 4203, name: 'memory', parent: 4201 },
        { pk: 4204, name: 'Timers', parent: 4201 },
        { pk: 4205, name: 'Memory', parent: 4202 },
      ],
    })
    await fake.seedCatalogue({
      templates: [
        { pk: 4211, name: 'Voltage supply' },
        { pk: 4212, name: 'Supply voltage' },
        { pk: 4213, name: 'Supply current' },
      ],
      companies: [
        { pk: 4221, name: 'Zed Searchable', is_manufacturer: false, is_supplier: true },
        { pk: 4222, name: 'searchable', is_manufacturer: true, is_supplier: false },
      ],
    })
    const found = async (path: string) => {
      const listed = await send('GET', `/api/${path}&ordering=name&limit=100`)
      assert.strictEqual(listed.status, 200, path)
      return (listed.body as { results: Json[] }).results.map((row) => row.pk)
    }
    assert.deepEqual(await found('part/category/?parent=4201&search=MEMORY'), [4202, 4203])
    assert.deepEqual(await found('part/category/?top_level=true&search=search%20TREE'), [4201])
    assert.deepEqual(await found('parameter/template/?search=supply%20VOLTAGE'), [4212, 4211])
    assert.deepEqual(await found('company/?search=Searchable'), [4222, 4221])
  })

  test('a deleted catalogue record is gone with what names it, and nothing new may name it', async () => {
    await fake.seedMatch({ categories: [{ pk: 4301, name: 'Above' }] })
    const made = async (path: string, body: Json) => {
      const reply = await send('POST', `/api/${path}/`, body)
      assert.strictEqual(reply.status, 201, JSON.stringify(reply.body))
      return (reply.body as Json).pk as number
    }
    const missing = (model: string) => ({
      status: 404,
      body: { detail: `No ${model} matches the given query.` },
    })
    const refusal = (field: string, pk: number) => ({
      status: 400,
      body: { [field]: [`Invalid pk "${pk}" - object does not exist.`] },
    })
    const read = (path: string) => send('GET', `/api/${path}/`)
    const category = await made('part/category', { name: 'Leaving', parent: 4301 })
    const child = await made('part/category', { name: 'Staying', parent: category })
    const template = await made('parameter/template', { name: 'Leaving template' })
    const kept = await made('parameter/template', { name: 'Kept template' })
    const link = await made('part/category/parameters', { category, template: kept })
    const cascaded = await made('part/category/parameters', { category: child, template })
    const maker = await made('company', {
      name: 'Leaving maker',
      is_manufacturer: true,
      is_supplier: false,
    })
    const part = await made('part', {
      name: 'Left behind',
      category,
      tags: [],
      copy_category_parameters: false,
    })
    const value = { model_type: 'part', model_id: part, template, data: 'x' }
    const parameter = await made('parameter', value)
    const makerPart = { part, manufacturer: maker, MPN: 'LEFT' }
    const made4 = await made('company/part/manufacturer', makerPart)

    await fake.deleteCatalogue('category', String(category))
    assert.deepEqual(await read(`part/category/${category}`), missing('PartCategory'))
    assert.strictEqual(((await read(`part/category/${child}`)).body as Json).parent, 4301)
    assert.strictEqual(((await read(`part/${part}`)).body as Json).category, 4301)
    const linkGone = missing('PartCategoryParameterTemplate')
    assert.deepEqual(await read(`part/category/parameters/${link}`), linkGone)

    await fake.deleteCatalogue('template', String(template))
    assert.deepEqual(await read(`parameter/template/${template}`), missing('ParameterTemplate'))
    assert.deepEqual(await read(`part/category/parameters/${cascaded}`), linkGone)
    assert.deepEqual(await read(`parameter/${parameter}`), missing('Parameter'))

    await fake.deleteCatalogue('company', String(maker))
    assert.deepEqual(await read(`company/${maker}`), missing('Company'))
    const gone = missing('ManufacturerPart')
    assert.deepEqual(await read(`company/part/manufacturer/${made4}`), gone)

    const create = (path: string, body: Json) => send('POST', `/api/${path}/`, body)
    const named = 'Names one deleted'
    assert.deepEqual(
      await create('part/category', { name: named, parent: category }),
      refusal('parent', category),
    )
    assert.deepEqual(
      await create('part', { name: named, category, tags: [], copy_category_parameters: false }),
      refusal('category', category),
    )
    assert.deepEqual(
      await create('part/category/parameters', { category, template: kept }),
      refusal('category', category),
    )
    assert.deepEqual(
      await create('part/category/parameters', { category: child, template }),
      refusal('template', template),
    )
    assert.deepEqual(await create('parameter', value), refusal('template', template))
    assert.deepEqual(
      await create('company/part/manufacturer', makerPart),
      refusal('manufacturer', maker),
    )

    // A deleted seed is gone too, and its link list then holds every category's.
    const other = await made('part/category/parameters', { category: child, template: kept })
    await fake.deleteCatalogue('category', '4301')
    assert.deepEqual(await read('part/category/4301'), missing('PartCategory'))
    const links = await send('GET', '/api/part/category/parameters/?category=4301&limit=100')
    assert.include(
      (links.body as { results: Json[] }).results.map((row) => row.pk),
      other,
    )
  })

  test('a PK no create has given out is missing, and a seed can’t have one', async () => {
    const missing = { status: 404, body: caseNamed('part_read_deleted').response.body }
    assert.deepEqual(await send('GET', '/api/part/8999/'), missing)
    assert.deepEqual(await send('POST', '/api/stock/', { ...STOCK_BODY, part: 8999 }), {
      status: 400,
      body: { part: 'Valid part must be supplied' },
    })
    const company = { name: 'Taken', is_manufacturer: true, is_supplier: false }
    const row = { part: 1, manufacturer: 1, manufacturer_name: 'M', mpn: 'M' }
    const supplied = { part: 1, supplier: 1, supplier_name: 'S', sku: 'S' }
    const parameter = { model_type: 'part', model_id: 1, template: 1, data: 'x' }
    for (const [kind, seed] of [
      ['parts', () => fake.seedMatch({ parts: [{ pk: 8101, name: 'x' }] })],
      ['manufacturerParts', () => fake.seedMatch({ manufacturerParts: [{ pk: 9101, ...row }] })],
      ['supplierParts', () => fake.seedMatch({ supplierParts: [{ pk: 9101, ...supplied }] })],
      ['parameters', () => fake.seedMatch({ parameters: [{ pk: 9101, ...parameter }] })],
      ['stock', () => fake.seedMatch({ stock: [{ pk: 7101, part: 1, quantity: '1' }] })],
      [
        'attachments',
        () => fake.seedMatch({ attachments: [{ pk: 13001, model_type: 'part', model_id: 1 }] }),
      ],
      ['categories', () => fake.seedMatch({ categories: [{ pk: 14001, name: 'x' }] })],
      [
        'categoryParameters',
        () => fake.seedMatch({ categoryParameters: [{ pk: 14001, category: 1, template: 1 }] }),
      ],
      ['templates', () => fake.seedCatalogue({ templates: [{ pk: 14001, name: 'x' }] })],
      ['companies', () => fake.seedCatalogue({ companies: [{ pk: 12001, ...company }] })],
    ] as const) {
      await expect(seed(), kind).rejects.toThrow(`fake_seed_pk_generated:${kind}`)
    }
  })

  /** Sends exactly these bytes, which `fetch` won't do for a `GET`. */
  function sendRaw(method: string, path: string, type: string, body: Buffer | string) {
    return new Promise<Reply>((resolve, reject) => {
      const headers = {
        authorization: `Token ${FAKE_WRITER_TOKEN}`,
        'content-type': type,
        'content-length': Buffer.byteLength(body),
      }
      const sent = httpRequest(`${fake.origin}${path}`, { method, headers }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const json = String(response.headers['content-type']).startsWith('application/json')
          resolve({ status: response.statusCode!, body: json ? JSON.parse(text) : text })
        })
      })
      sent.on('error', reject)
      sent.end(body)
    })
  }

  /** Every query and body the front door admits, by row, with the parameters each could omit. */
  function admittedRequests() {
    const form = imageForm(PNG)
    const upload = [
      ['model_type', 'part'],
      ['model_id', '1'],
      ['comment', 'c'],
    ].map(
      ([name, value]) =>
        `--bench-a\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    )
    const file =
      '--bench-a\r\nContent-Disposition: form-data; name="attachment"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\nx\r\n--bench-a--\r\n'
    const attachment = {
      contentType: 'multipart/form-data; boundary=bench-a',
      body: Buffer.from(upload.join('') + file),
    }
    const page = 'limit=1&offset=0'
    const attached = 'model_id=1&ordering=upload_date'
    const get = (path: string, optional: string[] = []) => ({ method: 'GET', path, optional })
    const json = (method: string, path: string) => ({
      method,
      path,
      optional: ['tags'],
      contentType: 'application/json',
      body: Buffer.from('{"unknown":1}'),
    })
    return [
      ...['', 'user/me/', 'user/me/roles/'].map((path) => get(`/api/${path}`)),
      get('/api/part/?limit=1'),
      get(`/api/part/?ordering=name&search=x&${page}`),
      get('/api/part/1/?tags=true', ['tags']),
      json('POST', '/api/part/?tags=true'),
      { method: 'PATCH', path: '/api/part/1/', optional: [], ...form },
      get(`/api/part/category/?ordering=name&search=x&${page}`, ['search']),
      // Without its parent, each is the picker's list of the whole tree.
      get(`/api/part/category/?parent=1&ordering=name&${page}`, ['parent']),
      get(`/api/part/category/?parent=1&search=x&ordering=name&${page}`, [
        'parent',
        'search',
        'ordering',
      ]),
      get(`/api/part/category/?top_level=true&name=x&ordering=name&${page}`, ['name', 'ordering']),
      get('/api/part/category/1/'),
      json('POST', '/api/part/category/'),
      get(`/api/part/category/parameters/?category=1&${page}`),
      get('/api/part/category/parameters/1/'),
      json('POST', '/api/part/category/parameters/'),
      get(`/api/parameter/template/?name=x&${page}`),
      get(`/api/parameter/template/?search=x&ordering=name&${page}`, ['ordering']),
      get(
        `/api/parameter/template/?enabled=true&for_model=part.part&ordering=name&search=x&${page}`,
        ['search'],
      ),
      get('/api/parameter/template/1/'),
      json('POST', '/api/parameter/template/'),
      get(`/api/parameter/?model_type=part&model_id=1&ordering=template&${page}`),
      get(`/api/parameter/?template=1&search=x&ordering=data&${page}`, ['search']),
      get(`/api/part/?parameter_1=x&ordering=name&${page}`),
      get(`/api/selection/1/entry/?active=true&value=x&${page}`, ['value']),
      get('/api/parameter/1/'),
      json('POST', '/api/parameter/'),
      json('PATCH', '/api/parameter/1/'),
      // Without its name, it is the manufacturer picker's list.
      get(`/api/company/?name=x&is_manufacturer=true&ordering=name&${page}`, [
        'name',
        'is_manufacturer',
      ]),
      get(`/api/company/?is_manufacturer=true&ordering=name&search=x&${page}`, [
        'search',
        'is_manufacturer',
      ]),
      get(`/api/company/?search=x&ordering=name&${page}`),
      get(`/api/tag/?search=x&ordering=name&${page}`, ['search']),
      get(`/api/company/?is_supplier=true&ordering=name&search=x&${page}`, [
        'search',
        'is_supplier',
      ]),
      get('/api/company/1/'),
      json('POST', '/api/company/'),
      { method: 'POST', path: '/api/company/', optional: [], ...form },
      ...['MPN=x', 'search=x', 'manufacturer=1', 'part=1'].map((filter) =>
        get(`/api/company/part/manufacturer/?${MAKER_LIST}&${filter}&${page}`),
      ),
      get('/api/company/part/manufacturer/1/'),
      json('POST', '/api/company/part/manufacturer/'),
      ...['SKU=x', 'supplier=1', 'part=1'].map((filter) =>
        get(`/api/company/part/?${SUPPLIER_LIST}&${filter}&${page}`),
      ),
      get('/api/company/part/1/'),
      json('POST', '/api/company/part/'),
      get('/api/stock/location/1/'),
      get(`/api/stock/location/?ordering=name&search=x&${page}`, ['search']),
      json('POST', '/api/stock/location/'),
      ...['part=1', 'batch=x', 'tags__name=x'].map((filter) =>
        get(`/api/stock/?include_variants=false&part_detail=true&ordering=part&${filter}&${page}`),
      ),
      get('/api/stock/1/?tags=true', ['tags']),
      json('POST', '/api/stock/?tags=true'),
      json('PATCH', '/api/stock/1/?tags=true'),
      ...['', 'link/', 'unlink/'].map((path) => json('POST', `/api/barcode/${path}`)),
      get('/api/note/1/'),
      json('POST', '/api/note/'),
      get(`/api/order/po/?tag_name=x&${page}`),
      get(`/api/order/po/?supplier=1&search=x&${page}`),
      get('/api/order/po/1/'),
      json('POST', '/api/order/po/'),
      ...['issue', 'complete', 'receive'].map((action) =>
        json('POST', `/api/order/po/1/${action}/`),
      ),
      get(`/api/order/po-line/?order=1&${page}`),
      get('/api/order/po-line/1/'),
      json('POST', '/api/order/po-line/'),
      get('/api/settings/global/PURCHASEORDER_AUTO_COMPLETE/'),
      get(`/api/attachment/?model_type=part&${attached}&${page}`),
      get(`/api/attachment/?model_type=manufacturerpart&${attached}&${page}`),
      get(`/api/attachment/?model_type=stockitem&${attached}&${page}`, ['ordering']),
      ...['part', 'manufacturerpart', 'supplierpart', 'stockitem', 'company', 'purchaseorder'].map(
        (model) =>
          get(`/api/attachment/?model_type=${model}&model_id=1&ordering=-upload_date&${page}`, [
            ...(model === 'stockitem' ? ['ordering'] : []),
          ]),
      ),
      get('/api/attachment/1/'),
      { method: 'POST', path: '/api/attachment/', optional: [], ...attachment },
      {
        method: 'POST',
        path: '/api/stock/attachment/',
        optional: [],
        contentType: 'text/plain',
        body: Buffer.from('any'),
      },
      get('/media/attachments/part/1/a.pdf'),
      get('/media/part_images/a.png'),
    ] as {
      method: string
      path: string
      optional: string[]
      contentType?: string
      body?: Buffer
    }[]
  }

  /** The values a parameter must not take. */
  function wrongValues(name: string, value: string) {
    if (name === 'limit') {
      return ['0', '101', '-1', '1.5', '']
    }
    if (name === 'offset') {
      return ['-1', '10001', 'x', '']
    }
    if (/^(parent|category|manufacturer|supplier|part|model_id|order|template)$/.test(name)) {
      return ['0', '-1', 'x', '1,2', '9223372036854775808', '']
    }
    const free = /^(name|search|MPN|SKU|batch|tags__name|tag_name|value|parameter_1)$/.test(name)
    if (value.endsWith('upload_date')) {
      // Either direction is read.
      return ['date', `${value}x`, '']
    }
    return free ? ['', '\u0000'] : [`-${value}`, `${value}x`, '']
  }

  /** The paths that differ from an admitted one in a single parameter. */
  function wrongPaths(path: string, optional: string[]) {
    const [collection, search = ''] = path.split('?')
    const query = new URLSearchParams(search)
    const changed = (change: (copy: URLSearchParams) => void) => {
      const copy = new URLSearchParams(query)
      change(copy)
      return `${collection}?${copy.toString()}`
    }
    const paths = [changed((copy) => copy.set('unknown', '1'))]
    for (const [name, value] of query) {
      paths.push(changed((copy) => copy.append(name, value)))
      paths.push(
        ...wrongValues(name, value).map((wrong) => changed((copy) => copy.set(name, wrong))),
      )
      const probe = search === 'limit=1'
      if (!['offset', ...optional].includes(name) && !probe) {
        paths.push(changed((copy) => copy.delete(name)))
      }
    }
    if (/\/1\/$/.test(collection!)) {
      paths.push(
        collection!.replace('/1/', '/0/'),
        collection!.replace('/1/', '/9223372036854775808/'),
      )
    }
    return paths
  }

  /** Bodies and content types that differ from an admitted request's. */
  function wrongBodies(contentType: string | undefined, body: Buffer | undefined) {
    if (!contentType || !body) {
      return [['application/json', Buffer.from('{}')]] as const
    }
    const wrongType = ['text/plain', body] as const
    if (contentType === 'application/json') {
      const texts = ['', '[]', '{"a":', 'null', '1']
      const forms = ['multipart/form-data; boundary=bench-a', body] as const
      return [wrongType, forms, ...texts.map((text) => [contentType, Buffer.from(text)] as const)]
    }
    const replaced = (from: string | Buffer, to: string) => {
      const at = body.indexOf(from)
      assert.ok(at >= 0, String(from))
      return [
        contentType,
        Buffer.concat([
          body.subarray(0, at),
          Buffer.from(to),
          body.subarray(at + Buffer.byteLength(from)),
        ]),
      ] as const
    }
    const common = [
      wrongType,
      ['application/json', body] as const,
      [contentType, body.subarray(0, -4)] as const,
      replaced(/name="(image|attachment)"/.exec(body.toString('latin1'))![0], 'name="other"'),
    ]
    if (body.includes('name="attachment"')) {
      return [...common, replaced('a.pdf', 'a.exe'), replaced('application/pdf', 'image/png')]
    }
    return [
      ...common,
      // A text field, WebP, a type that isn't the file's, and bytes that aren't an image.
      replaced(
        /; filename="[^"]+"\r\nContent-Type: image\/png/.exec(body.toString('latin1'))![0],
        '',
      ),
      replaced('Content-Type: image/png', 'Content-Type: image/webp'),
      replaced('Content-Type: image/png', 'Content-Type: image/jpeg'),
      replaced(PNG.subarray(0, 8), 'not a png'),
      replaced(PNG, ''),
    ]
  }

  test('the front door refuses a request that differs from a row in any one way', async () => {
    const refusal = { status: 501, body: { fake_unmodelled: 'front_door' } }
    const requests = admittedRequests()
    const pathname = (path: string) => path.split('?')[0]!
    for (const row of FRONT_DOOR) {
      const covered = requests.filter(
        (each) => each.method === row.method && row.path.test(pathname(each.path)),
      )
      assert.ok(covered.length > 0, `${row.method} ${String(row.path)}`)
    }
    const rows = async () => {
      const counted = await db.pool.query(
        `SELECT (SELECT count(*) FROM fake_part) + (SELECT count(*) FROM fake_supported)
              + (SELECT count(*) FROM fake_record) + (SELECT count(*) FROM fake_company)
              + (SELECT count(*) FROM fake_stock) + (SELECT count(*) FROM fake_part_attachment)
              + (SELECT count(*) FROM fake_part_image) + (SELECT count(*) FROM fake_order)
              + (SELECT count(*) FROM fake_order_line) AS n`,
      )
      return Number(counted.rows[0].n)
    }
    const before = await rows()
    for (const { method, path, optional, contentType, body } of requests) {
      const label = `${method} ${path}`
      const type = contentType ?? 'application/json'
      for (const wrong of wrongPaths(path, optional)) {
        const reply = await sendRaw(method, wrong, type, body ?? '')
        assert.deepEqual(reply, refusal, `${method} ${wrong}`)
      }
      const anyBody = path === '/api/stock/attachment/'
      for (const [wrongType, bytes] of anyBody ? [] : wrongBodies(contentType, body)) {
        const reply = await sendRaw(method, path, wrongType, bytes)
        assert.deepEqual(reply, refusal, `${label} ${wrongType} ${bytes.toString('latin1')}`)
      }
      for (const wrongMethod of ['PUT', 'DELETE']) {
        assert.deepEqual(await sendRaw(wrongMethod, path, type, body ?? ''), refusal, label)
      }
    }
    assert.strictEqual(await rows(), before)
    for (const { method, path, contentType, body } of requests) {
      const reply = await sendRaw(method, path, contentType ?? 'application/json', body ?? '')
      assert.notDeepEqual(reply, refusal, `${method} ${path}`)
      assert.notStrictEqual(reply.status, 500, `${method} ${path}`)
    }
  })

  test('the front door takes every list the app’s Match reads build', async () => {
    const page = { limit: 100, offset: 100 }
    await fake.seedMatch({ categories: [{ pk: 4401, name: 'Listed under' }] })
    await fake.seedCatalogue({ templates: [{ pk: 4402, name: 'Listed by value' }] })
    const operations: MatchListOperation[] = [
      { kind: 'search_parts', search: 'x', ...page },
      { kind: 'list_manufacturer_parts', mpn: 'x', ...page },
      { kind: 'list_manufacturer_parts', search: 'x', manufacturer: '1', part: '1', ...page },
      { kind: 'list_supplier_parts', sku: 'x', supplier: '1', part: '1', ...page },
      { kind: 'list_stock', part: '1', batch: 'x', nsn_tag: NSN_TAG, ...page },
      { kind: 'list_part_parameters', part: '1', ...page },
      { kind: 'list_part_attachments', part: '1', ...page },
      { kind: 'list_category_parameters', category: '1' },
      { kind: 'list_child_categories', parent: '4401', name: 'x', search: 'x', ...page },
      { kind: 'list_top_categories', name: 'x', search: 'x', ...page },
      { kind: 'search_parameter_templates', search: 'x', ...page },
      { kind: 'list_companies', name: 'x', ...page },
      { kind: 'list_companies', search: 'x', ...page },
      { kind: 'list_tags', ...page },
      { kind: 'list_tags', search: 'x', ...page },
      { kind: 'list_selection_entries', selection_list: '7', value: 'x', ...page },
      { kind: 'search_template_values', template: '4402', search: 'x', ...page },
      { kind: 'list_parts_by_value', template: '4402', value: 'x', ...page },
    ]
    for (const operation of operations) {
      const reply = await send('GET', matchListPath(operation))
      assert.strictEqual(reply.status, 200, operation.kind)
    }
  })

  test('a Part’s newest stock is its own items in full, the latest created first', async () => {
    await fake.seedMatch({ parts: [{ pk: 4402, name: 'Stocked twice', image: null }] })
    const item = { part: '4402', location: null, quantity: '5' }
    const older = await fake.addItem({ ...item, created: new Date('2026-01-02T03:04:05Z') })
    const newer = await fake.addItem(item)
    const list = (offset: number) =>
      '/api/stock/?part=4402&include_variants=false&ordering=-creation_date&limit=1' +
      `&offset=${offset}`

    const [first, second] = [await send('GET', list(0)), await send('GET', list(1))]

    const page = (reply: typeof first) => reply.body as { count: number; results: Json[] }
    assert.deepEqual(
      [page(first), page(second)].map(({ count, results }) => [
        count,
        results.map((row) => row.pk),
      ]),
      [
        [2, [Number(newer)]],
        [2, [Number(older)]],
      ],
    )
    const listed = page(second).results[0]!
    assert.strictEqual(listed.creation_date, '2026-01-02 03:04')
    assert.deepEqual((await send('GET', `/api/stock/${older}/`)).body, listed)
  })

  test('a Part’s newest stock leaves out items with no date only when a day is asked for', async () => {
    await fake.seedMatch({ parts: [{ pk: 4403, name: 'Stocked undated', image: null }] })
    const item = { part: '4403', location: null, quantity: '5' }
    const undated = await fake.addItem({ ...item, created: null })
    const older = await fake.addItem({ ...item, created: new Date('2026-01-01T23:59:00Z') })
    const [first, second] = [await fake.addItem(item), await fake.addItem(item)]
    const listed = async (day = '') => {
      const list = '/api/stock/?part=4403&include_variants=false&ordering=-creation_date&limit=25'
      const reply = await send('GET', list + day)
      return (reply.body as { results: Json[] }).results.map((row) => String(row.pk))
    }

    // PostgreSQL sorts nulls first when descending, and one time by the PK, as descending.
    const all = await listed()
    assert.strictEqual(all[0], undated)
    assert.strictEqual(all.at(-1), older)
    assert.deepEqual(await listed('&created_after=2026-01-02'), [second, first])
  })

  test('a deleted Part’s newest stock is refused, not empty', async () => {
    await fake.seedMatch({ parts: [{ pk: 4404, name: 'Stocked and gone', image: null }] })
    await fake.addItem({ part: '4404', location: null, quantity: '5' })
    await fake.deletePart('4404')

    const reply = await send(
      'GET',
      '/api/stock/?part=4404&include_variants=false&ordering=-creation_date&limit=25',
    )

    const part = ['Select a valid choice. That choice is not one of the available choices.']
    assert.deepEqual(reply, { status: 400, body: { part } })
  })

  test('stock created with no location goes to its Part’s default one', async () => {
    await fake.setDefaultLocation('13', '48')
    const placed = async (body: Json) => {
      const reply = await send('POST', '/api/stock/', { ...STOCK_BODY, part: 13, ...body })
      const [row] = reply.body as Json[]
      const read = await send('GET', `/api/stock/${String(row!.pk)}/`)
      assert.strictEqual((read.body as Json).location, row!.location)
      return row!.location
    }

    assert.strictEqual(await placed({ location: null }), 48)
    assert.strictEqual(await placed({ location: 43 }), 43)
    await fake.deleteOwnRecord('location', '48')
    assert.isNull(await placed({ location: null }))
  })

  test('a checkbox stores a word as InvenTree reads it, and an unknown one as false', async () => {
    await fake.seedMatch({ parts: [{ pk: 4405, name: 'Flagged', image: null }] })
    const words = { Yes: 'True', on: 'True', No: 'False', maybe: 'False' }
    await fake.seedCatalogue({
      templates: Object.keys(words).map((word, index) => ({
        pk: 4410 + index,
        name: `Flag ${word}`,
        checkbox: true,
      })),
    })
    for (const [index, [word, stored]] of Object.entries(words).entries()) {
      const reply = await send('POST', '/api/parameter/', {
        model_type: 'part',
        model_id: 4405,
        template: 4410 + index,
        data: word,
      })
      assert.deepInclude(reply.body, { data: stored }, word)
    }
  })

  test('a write with any one field missing, extra or of another type is refused', async () => {
    await fake.seedMatch({
      categories: [{ pk: 4301, name: 'Shaped' }],
      parts: [{ pk: 4302, name: 'Shaped' }],
    })
    await fake.seedCatalogue({
      templates: [{ pk: 4303, name: 'Shaped' }],
      companies: [{ pk: 4304, name: 'Shaped', is_manufacturer: true, is_supplier: true }],
    })
    const item = await createItem({ part: 4302 })
    const parameter = { model_type: 'part', model_id: 4302, template: 4303, data: 'a' }
    const { pk } = (await send('POST', '/api/parameter/', parameter)).body as Json
    const details = sequenceNamed('sequence_stock_patch_details').steps[1]!.request.body as Json
    const roles = { is_manufacturer: true, is_supplier: true }
    const tagged = { name: 'S', category: 4301, tags: ['s'], copy_category_parameters: false }
    // Each valid body, with the fields InvenTree lets a request leave out.
    const writes: [string, string, Json, string[]][] = [
      ['POST', '/api/part/', tagged, []],
      ['POST', '/api/part/category/', { name: 'S', parent: 4301 }, ['parent']],
      ['POST', '/api/part/category/parameters/', { category: 4301, template: 4303 }, []],
      ['POST', '/api/parameter/template/', { name: 'S', units: 'ohm' }, ['units']],
      ['POST', '/api/parameter/', { ...parameter, model_id: 4305 }, []],
      ['PATCH', `/api/parameter/${String(pk)}/`, { data: 'b' }, []],
      ['POST', '/api/company/', { name: 'S', is_manufacturer: true, is_supplier: false }, []],
      ['POST', '/api/company/', { name: 'Shaped seller', description: 'S', ...roles }, []],
      ['POST', '/api/company/part/manufacturer/', { part: 4302, manufacturer: 4304, MPN: 'S' }, []],
      ['POST', '/api/company/part/', { part: 4302, supplier: 4304, SKU: 'S' }, []],
      ['POST', '/api/stock/location/', { name: 'S', description: '', parent: null }, []],
      ['POST', '/api/stock/', { ...STOCK_BODY, part: 4302 }, ['location']],
      ['PATCH', `/api/stock/${item}/`, { tags: ['s'] }, []],
      ['PATCH', `/api/stock/${item}/`, details, []],
      ['POST', '/api/note/', noteOn(item), []],
    ]
    for (const [method, path, body, optional] of writes) {
      const variants: Json[] = [{ ...body, unknown: 1 }]
      for (const name of Object.keys(body)) {
        const wrong = [null, [], {}, [{}], 1.5, -1, ' padded ', '<b>', 'x'.repeat(50_001)]
        const nullable = body[name] === null || ['location'].includes(name)
        // No tags at all is a list InvenTree takes.
        const taken = (value: unknown) =>
          (nullable && value === null) || (name === 'tags' && value === wrong[1])
        const values = wrong.filter((value) => !taken(value))
        variants.push(...values.map((value) => ({ ...body, [name]: value })))
        if (!optional.includes(name)) {
          variants.push(without(body, [name]))
        }
      }
      for (const variant of variants) {
        const reply = await send(method, path, variant)
        const label = `${method} ${path} ${JSON.stringify(variant).slice(0, 200)}`
        assert.strictEqual(reply.status, 501, label)
      }
      const reply = await send(method, path, body)
      assert.ok([200, 201].includes(reply.status), `${reply.status} ${method} ${path}`)
    }
  })

  test('a held reply waits until the test lets it go, and holds up nothing else', async () => {
    const part = '/api/part/4302/'
    for (const { fault, hold, other } of [
      { fault: 'hold_response', hold: () => createItem(), other: () => send('GET', part) },
      { fault: 'hold_reads', hold: () => send('GET', part), other: () => createItem() },
    ]) {
      const before = (await fake.items()).length
      let answered = false
      await fake.fault(fault)
      const held = hold().then(() => (answered = true))
      await other()
      await until(
        'the item is stored',
        () => fake.items(),
        (items) => items.length === before + 1,
      )
      assert.isFalse(answered, fault)

      await fake.fault('none')
      await held
    }
  })

  test('requests and a test’s own changes take turns, across two listeners', async () => {
    await fake.seedCatalogue({ templates: [{ pk: 4201, name: 'Turns' }] })
    const seeded = Array.from({ length: 6 }, (_, index) => ({
      pk: 4210 + index,
      model_type: 'part',
      model_id: 4202,
      template: 4201,
      data: 'first',
    }))
    await fake.seedMatch({ parameters: seeded })
    const item = await createItem()
    for (const { pk } of seeded) {
      const path = `/api/parameter/${pk}/`
      const read = async () => ((await send('GET', path)).body as Json).data
      // One read is answered before the change, whichever comes first, and only one change is made.
      await fake.fault('parameter_changes_after_read')
      const both = await Promise.all([read(), read()])
      assert.deepEqual(both.sort(), ['edited', 'first'])
      assert.strictEqual(await read(), 'edited')
      // Each update answers the value it stored.
      const replies = await Promise.all(
        ['one', 'two', 'three'].map((data) => send('PATCH', path, { data })),
      )
      assert.deepEqual(
        replies.map((reply) => (reply.body as Json).data),
        ['one', 'two', 'three'],
      )
      const doomed = await createItem()
      await lost('stock_tags_deferred', () =>
        send('PATCH', `/api/stock/${doomed}/?tags=true`, { tags: ['turn'] }),
      )
      const [committed] = await Promise.all([
        fake.commitDeferredTags(),
        fake.deleteItem(String(doomed)),
        send('GET', `/api/stock/${doomed}/?tags=true`),
      ])
      assert.strictEqual(committed, 1)
    }
    assert.strictEqual((await send('GET', `/api/stock/${item}/`)).status, 200)

    const second = await fifthFake(db.pool)
    try {
      const body = JSON.stringify({ name: 'Turned', is_manufacturer: true, is_supplier: false })
      const replies = await Promise.all(
        [fake, second].map(({ origin }) =>
          fetch(`${origin}/api/company/`, {
            method: 'POST',
            headers: {
              authorization: `Token ${FAKE_WRITER_TOKEN}`,
              'content-type': 'application/json',
            },
            body,
          }),
        ),
      )
      const statuses = replies.map((reply) => reply.status)
      assert.deepEqual(statuses.sort(), [201, 400])
    } finally {
      await second.close()
    }
  })

  test('the manual fixture runs a /5 deployment on the /5 fake', async () => {
    const fixture = await manualFixture()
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
        { build: 'bench-effects/5', capability: 'owned-fake-effects/5' },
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
