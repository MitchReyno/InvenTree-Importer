import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, afterAll, beforeAll, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { manualFixture } from '#test/support/manual.ts'
import { caseNamed, sequenceNamed, type RecordedStep } from '#test/support/inventree-recordings.ts'

useSystemClock()

describe('inventree-1.5.0-fake', () => {
  // Replays the task 1 recordings (`tests/fixtures/inventree-1.5.0/`) against the owned fake in its
  // InvenTree 1.5.0 behaviour, so the fake cannot drift from what the real server answered. PKs
  // differ: each replay maps the recorded item to the one the fake created.

  type Json = Record<string, unknown>

  /**
   * Keys the fake leaves out of stock replies: they describe the Part and location records, which
   * the fake does not hold.
   */
  const OMITTED_STOCK_KEYS = [
    'part_detail',
    'location_detail',
    'location_path',
    'supplier_part_detail',
  ]

  function recordedCase(name: string): RecordedStep {
    return caseNamed(name)
  }

  function recordedSteps(name: string): RecordedStep[] {
    return sequenceNamed(name).steps
  }

  function without(value: unknown, keys: string[]): Json {
    const copy = { ...(value as Json) }
    for (const key of keys) {
      delete copy[key]
    }
    return copy
  }

  /** A reply whose items' creation times keep only their form, since each run makes new items. */
  function untimed(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value), (key, field: unknown) =>
      key === 'creation_date' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(field))
        ? 'YYYY-MM-DD HH:MM'
        : field,
    )
  }

  function barcodeHash(data: string) {
    return createHash('md5').update(data).digest('hex')
  }

  /** The recorded stock item 5 was created as `stock_create_plain` sent it. */
  const ITEM_BODY = recordedCase('stock_create_plain').request.body as Json

  let db: Awaited<ReturnType<typeof isolatedDatabase>>
  let fake: Awaited<ReturnType<typeof inventoryFake>>

  beforeAll(async () => {
    db = await isolatedDatabase({ migrate: false })
    fake = await inventoryFake(db.pool, 0, false, false, true, true, '127.0.0.1', 'inventree-1.5.0')
  })

  afterAll(async () => {
    await fake?.close()
    await db?.dispose()
  })

  async function send(
    method: string,
    path: string,
    body?: unknown,
    token: string = FAKE_WRITER_TOKEN,
  ): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${fake.origin}${path}`, {
      method,
      headers: { authorization: `Token ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  /** A multipart body framed as the app's attachment wire frames one. */
  function multipart(fields: Record<string, string>, file: Buffer) {
    const boundary = `bench-${randomUUID()}`
    const chunks: Buffer[] = []
    for (const [name, value] of Object.entries(fields)) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        ),
      )
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="bench-${randomUUID()}.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    )
    return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
  }

  async function upload(fields: Record<string, string>, file: Buffer) {
    const { body, contentType } = multipart(fields, file)
    const response = await fetch(`${fake.origin}/api/attachment/`, {
      method: 'POST',
      headers: { authorization: `Token ${FAKE_WRITER_TOKEN}`, 'content-type': contentType },
      body,
    })
    return { status: response.status, body: (await response.json()) as Json }
  }

  async function createItem(body: Json = ITEM_BODY): Promise<number> {
    const created = await send('POST', '/api/stock/', body)
    assert.strictEqual(created.status, 201)
    return Number((created.body as Json[])[0]!.pk)
  }

  /** Replaces the recorded item's PK, in the forms the barcode replies spell it, by the fake's. */
  function mapped(value: unknown, recordedPk: number, fakePk: number): unknown {
    if (value === undefined) {
      return undefined
    }
    const text = JSON.stringify(value)
      .replaceAll(`"stockitem":${recordedPk},`, `"stockitem":${fakePk},`)
      .replaceAll(`"stockitem":${recordedPk}}`, `"stockitem":${fakePk}}`)
      .replaceAll(`"pk":${recordedPk},`, `"pk":${fakePk},`)
      .replaceAll(`"pk":${recordedPk}}`, `"pk":${fakePk}}`)
      .replaceAll(`"pk":"${recordedPk}"`, `"pk":"${fakePk}"`)
      .replaceAll(`/api/stock/${recordedPk}/`, `/api/stock/${fakePk}/`)
      .replaceAll(`/web/stock/item/${recordedPk}"`, `/web/stock/item/${fakePk}"`)
    return JSON.parse(text)
  }

  /** A barcode reply naming a stock item, without the Part detail the fake does not hold. */
  function withoutPartDetail(body: unknown): Json {
    const value = structuredClone(body) as Json
    const item = value.stockitem as Json | undefined
    if (item?.instance) {
      item.instance = without(item.instance, ['part_detail'])
    }
    return value
  }

  test('the API root, identity reads and an unknown token answer exactly as recorded', async () => {
    for (const name of [
      'api_root',
      'user_me_writer',
      'user_me_roles_writer',
      'user_me_reader',
      'user_me_roles_reader',
    ]) {
      const recorded = recordedCase(name)
      const token = name.endsWith('_reader') ? FAKE_READER_TOKEN : FAKE_WRITER_TOKEN
      assert.deepEqual(
        await send(recorded.request.method, recorded.request.path, undefined, token),
        recorded.response,
        name,
      )
    }
    for (const step of recordedSteps('sequence_invalid_token')) {
      assert.deepEqual(
        await send(step.request.method, step.request.path, undefined, 'unknown-token'),
        step.response,
      )
    }
  })

  test('an unknown token is refused before any write', async () => {
    const before = (await fake.items()).length
    const refused = await send('POST', '/api/stock/', ITEM_BODY, 'unknown-token')
    assert.deepEqual(refused, recordedSteps('sequence_invalid_token')[0]!.response)
    assert.strictEqual((await fake.items()).length, before)
    // DRF answers 401, not 403, only with the first authenticator's `Token` challenge.
    const challenged = await fetch(`${fake.origin}/api/user/me/`, {
      headers: { authorization: 'Token unknown-token' },
    })
    await challenged.body?.cancel()
    assert.strictEqual(challenged.headers.get('www-authenticate'), 'Token')
  })

  test('a stock create replies with a one-row list matching each recorded create', async () => {
    for (const name of [
      'stock_create_plain',
      'stock_create_decimal_quantity',
      'stock_create_with_barcode',
      'stock_create_with_tags',
      'stock_create_with_tags_query',
    ]) {
      const recorded = recordedCase(name)
      const reply = await send('POST', recorded.request.path, recorded.request.body)
      assert.strictEqual(reply.status, recorded.response.status, name)
      const rows = reply.body as Json[]
      const recordedRows = recorded.response.body as Json[]
      assert.strictEqual(rows.length, 1, name)
      assert.deepEqual(
        untimed(without(rows[0], ['pk'])),
        untimed(without(recordedRows[0], ['pk', ...OMITTED_STOCK_KEYS])),
        name,
      )
    }
  })

  test('a stock create stores neither the barcode nor the tags it echoes', async () => {
    const [create, read, queryCreate, queryRead] = recordedSteps('sequence_stock_tag_writes')
    for (const [write, check] of [
      [create!, read!],
      [queryCreate!, queryRead!],
    ] as const) {
      const created = await send(write.request.method, write.request.path, write.request.body)
      const row = (created.body as Json[])[0]!
      assert.deepEqual(row.tags, (write.response.body as Json[])[0]!.tags)
      const readBack = (await send('GET', `/api/stock/${row.pk}/?tags=true`)).body as Json
      // The recorded reads are trimmed to `pk` and `tags`.
      assert.deepEqual(
        { pk: readBack.pk, tags: readBack.tags },
        { ...(check.response.body as Json), pk: row.pk },
      )
    }
    const keyed = await createItem(recordedCase('stock_create_with_barcode').request.body as Json)
    const keyedRead = await send('GET', `/api/stock/${keyed}/`)
    assert.strictEqual((keyedRead.body as Json).barcode_hash, '')
  })

  test('a stock read has the recorded shape, with tags only on request', async () => {
    const pk = await createItem()
    for (const [name, path] of [
      ['stock_read', `/api/stock/${pk}/`],
      ['stock_read_tags', `/api/stock/${pk}/?tags=true`],
    ] as const) {
      const recorded = recordedCase(name)
      const read = await send('GET', path)
      assert.strictEqual(read.status, 200)
      // The recorded item carried a key; this one is fresh.
      assert.deepEqual(
        untimed(without(read.body, ['pk', 'barcode_hash'])),
        untimed(without(recorded.response.body, ['pk', 'barcode_hash', 'part_detail'])),
        name,
      )
      assert.strictEqual((read.body as Json).barcode_hash, '')
    }
  })

  test('barcode scans, links and unlinks replay the recorded replies', async () => {
    const miss = recordedCase('barcode_scan_miss')
    const key = (miss.request.body as { barcode: string }).barcode
    const readerMiss = recordedCase('barcode_scan_miss_reader')
    assert.deepEqual(
      await send('POST', '/api/barcode/', readerMiss.request.body, FAKE_READER_TOKEN),
      readerMiss.response,
    )
    assert.deepEqual(await send('POST', '/api/barcode/', miss.request.body), miss.response)

    // Item 5 in the recordings; item 10 is another item the key was offered to.
    const item = await createItem()
    const other = await createItem()
    const replay = async (name: string, recordedPk: number, fakePk: number) => {
      const recorded = recordedCase(name)
      const reply = await send(
        'POST',
        recorded.request.path,
        mapped(recorded.request.body, recordedPk, fakePk),
      )
      assert.deepEqual(
        untimed(reply),
        untimed({
          status: recorded.response.status,
          body: withoutPartDetail(mapped(recorded.response.body, 5, item)),
        }),
        name,
      )
    }
    await replay('barcode_link_free', 5, item)
    await replay('barcode_scan_hit', 5, item)
    await replay('barcode_link_same_item_again', 5, item)
    await replay('barcode_link_taken', 10, other)
    await replay('barcode_link_item_already_has_barcode', 5, item)
    await replay('barcode_unlink', 5, item)
    await replay('barcode_scan_after_unlink', 5, item)
    await replay('barcode_link_relink', 5, item)
    const keyed = await send('GET', `/api/stock/${item}/`)
    assert.strictEqual((keyed.body as Json).barcode_hash, barcodeHash(key))
  })

  test('a link to a keyed item replaces its key, as recorded', async () => {
    const item = await createItem()
    for (const step of recordedSteps('sequence_link_replaces_key')) {
      const reply = await send(
        step.request.method,
        String(mapped(step.request.path, 11, item)),
        mapped(step.request.body, 11, item),
      )
      const expected = mapped(step.response.body, 11, item) as Json
      const shown =
        step.request.method === 'GET'
          ? Object.fromEntries(
              Object.keys(expected).map((name) => [name, (reply.body as Json)[name]]),
            )
          : reply.body
      assert.deepEqual(
        { status: reply.status, body: shown },
        { status: step.response.status, body: expected },
      )
    }
  })

  test('attachments take stockitem and part, refuse dotted names and files over 10 MiB', async () => {
    const item = await createItem()
    const file = Buffer.from('fake png bytes')
    const recordedUpload = recordedCase('stock_attachment_upload')
    const uploaded = await upload(
      {
        model_type: 'stockitem',
        model_id: String(item),
        comment: 'Bench Intake artifact recording',
      },
      file,
    )
    assert.strictEqual(uploaded.status, 201)
    const filename = String(uploaded.body.filename)
    const variable = ['pk', 'attachment', 'filename', 'file_size', 'model_id', 'upload_date']
    assert.deepEqual(
      without(uploaded.body, variable),
      without(recordedUpload.response.body, variable),
    )
    assert.strictEqual(uploaded.body.attachment, `/media/attachments/stockitem/${item}/${filename}`)
    assert.strictEqual(uploaded.body.model_id, item)
    assert.strictEqual(uploaded.body.file_size, file.length)
    assert.match(String(uploaded.body.upload_date), /^\d{4}-\d{2}-\d{2}$/)

    const read = await send('GET', `/api/attachment/${uploaded.body.pk}/`)
    assert.strictEqual(read.status, 200)
    assert.deepEqual(
      without(read.body, variable),
      without(recordedCase('stock_attachment_read').response.body, variable),
    )

    const dotted = recordedCase('dotted_model_type_attachment')
    assert.deepEqual<{ status: number; body: unknown }>(
      await upload(
        { model_type: 'stock.stockitem', model_id: String(item), comment: 'dotted' },
        file,
      ),
      dotted.response,
    )
    const limit = recordedCase('attachment_over_upload_limit')
    assert.deepEqual<{ status: number; body: unknown }>(
      await upload(
        { model_type: 'stockitem', model_id: String(item), comment: 'too large' },
        Buffer.alloc(10 * 1024 * 1024 + 1),
      ),
      limit.response,
    )

    const recordedPart = recordedCase('part_attachment_upload_provenance')
    const partUpload = await upload(
      { model_type: 'part', model_id: '13', comment: 'Import provenance' },
      file,
    )
    assert.strictEqual(partUpload.status, 201)
    assert.deepEqual(
      without(partUpload.body, variable),
      without(recordedPart.response.body, variable),
    )
    assert.strictEqual(
      partUpload.body.attachment,
      `/media/attachments/part/13/${String(partUpload.body.filename)}`,
    )

    const legacy = recordedCase('legacy_stock_attachment_route')
    const { body, contentType } = multipart(
      { model_type: 'stockitem', model_id: String(item), comment: 'legacy' },
      file,
    )
    const response = await fetch(`${fake.origin}/api/stock/attachment/`, {
      method: 'POST',
      headers: { authorization: `Token ${FAKE_WRITER_TOKEN}`, 'content-type': contentType },
      body,
    })
    assert.strictEqual(response.status, legacy.response.status)
    assert.deepEqual(
      await response.json(),
      JSON.parse(
        JSON.stringify(legacy.response.body).replace('http://inventree.test', fake.origin),
      ),
    )
  })

  test('a parameter create replies with the dotted model label', async () => {
    const recorded = recordedCase('parameter_create')
    const reply = await send('POST', '/api/parameter/', recorded.request.body)
    assert.strictEqual(reply.status, 201)
    const expected = recorded.response.body as Json
    for (const name of ['template', 'model_type', 'model_id', 'data']) {
      assert.deepEqual((reply.body as Json)[name], expected[name], name)
    }
  })

  test('a Part’s stock list holds a created item as recorded', async () => {
    const recorded = recordedCase('stock_list_for_part')
    const [row] = (recorded.response.body as { results: Json[] }).results
    const pk = await createItem({ ...ITEM_BODY, part: 77, quantity: String(row!.quantity) })
    const path = recorded.request.path.replace('part=1&', 'part=77&')
    const listed = await send('GET', path, undefined, FAKE_READER_TOKEN)
    assert.strictEqual(listed.status, 200)
    const { results, ...page } = listed.body as { results: Json[] }
    assert.deepEqual(page, without(recorded.response.body, ['results']))
    assert.strictEqual(results.length, 1)
    const { batch, quantity } = row!
    assert.deepInclude(results[0], { pk, part: 77, batch, quantity })
  })

  test('a Part a run made reads with its PKs as numbers and every field Match reads', async () => {
    const sent = { name: 'Made', category: '81', tags: ['made'], copy_category_parameters: false }
    const made = await send('POST', '/api/part/?tags=true', sent)
    const pk = Number((made.body as Json).pk)
    const { status, body } = await send('GET', `/api/part/${pk}/`)
    assert.strictEqual(status, 200)
    const recorded = recordedCase('part_read').response.body as Json
    const read = ['IPN', 'description', 'image', 'active', 'variant_of', 'purchaseable']
    const defaults = Object.fromEntries(read.map((name) => [name, recorded[name]]))
    assert.deepInclude(body, { ...defaults, pk, name: 'Made', category: 81 })
  })

  test('a route or request neither recorded nor in the /3 scope gets 501 fake_unmodelled', async () => {
    const item = await createItem()
    for (const [method, path, body, token] of [
      // Routes outside both lists: an unlisted read and unlisted writes, one of them recorded.
      ['GET', '/api/build/', undefined, FAKE_WRITER_TOKEN],
      ['POST', '/api/build/', { part: 5, quantity: 1 }, FAKE_WRITER_TOKEN],
      ['PATCH', `/api/stock/${item}/`, { tags: ['NOS'] }, FAKE_WRITER_TOKEN],
      ['GET', '/api/build/', undefined, 'unknown-token'],
      // InvenTree's own JSON barcode is recorded, but the `/4` steps only scan their own keys.
      ['POST', '/api/barcode/', { barcode: '{"stockitem":1}' }, FAKE_WRITER_TOKEN],
      ['POST', '/api/barcode/unlink/', { stockitem: item }, FAKE_WRITER_TOKEN],
      ['POST', '/api/stock/', ITEM_BODY, FAKE_READER_TOKEN],
      ['POST', '/api/stock/', { ...ITEM_BODY, batch: 'B7' }, FAKE_WRITER_TOKEN],
      [
        'POST',
        '/api/parameter/',
        { model_type: 'part.part', model_id: 5, template: 1, data: 'x' },
        FAKE_WRITER_TOKEN,
      ],
    ] as const) {
      const reply = await send(method, path, body, token)
      assert.strictEqual(reply.status, 501, `${method} ${path}`)
      assert.ok((reply.body as Json).fake_unmodelled, `${method} ${path}`)
    }
  })

  test('a link to an item that isn’t there is refused, naming the item', async () => {
    const link = { barcode: 'bi1:x:y', stockitem: 99999 }
    const reply = await send('POST', '/api/barcode/link/', link)
    assert.strictEqual(reply.status, 400)
    assert.deepEqual(reply.body, {
      stockitem: ['Invalid pk "99999" - object does not exist.'],
    })
  })

  test('a deleted stock item, Part or attachment reads as recorded', async () => {
    const item = await createItem()
    const attached = await upload(
      { model_type: 'stockitem', model_id: String(item), comment: 'doomed' },
      Buffer.from('doomed'),
    )
    await fake.deleteItem(String(item))
    await fake.deletePart('144')
    await db.pool.query('DELETE FROM fake_part_attachment WHERE pk = $1', [
      String(attached.body.pk),
    ])
    for (const [path, recording] of [
      [`/api/stock/${item}/`, 'stock_read_deleted'],
      ['/api/stock/99999/', 'stock_read_deleted'],
      ['/api/part/144/', 'part_read_deleted'],
      [`/api/attachment/${attached.body.pk}/`, 'attachment_read_deleted'],
    ] as const) {
      assert.deepEqual(await send('GET', path), recordedCase(recording).response, path)
    }
  })

  test('a deleted Part takes what belongs to it, and refuses updates and new stock', async () => {
    await fake.seedMatch({
      parts: [{ pk: 171, name: 'DOOMED-171', image: null }],
      parameters: [{ pk: 5171, model_type: 'part', model_id: 171, template: 202, data: '' }],
    })
    const created = await send('POST', '/api/stock/', { ...ITEM_BODY, part: '171' })
    const item = (created.body as unknown as Json[])[0]!.pk
    await fake.deletePart('171')
    const gone = recordedCase('part_read_deleted').response
    assert.deepEqual(await send('GET', '/api/part/171/'), gone)
    assert.deepEqual(await send('PATCH', '/api/part/171/', { image: 'x' }), gone)
    // Not recorded: the detail 1.5.0's source gives, as an attachment's recorded 404 does.
    assert.deepEqual(await send('GET', '/api/parameter/5171/'), {
      status: 404,
      body: { detail: 'No Parameter matches the given query.' },
    })
    assert.strictEqual((await send('GET', `/api/stock/${String(item)}/`)).status, 404)
    const refused = await send('POST', '/api/stock/', { ...ITEM_BODY, part: '171' })
    assert.strictEqual(refused.status, 400)
  })

  test('records on no Part outlive it, until they are deleted themselves', async () => {
    const file = Buffer.from('synthetic photo')
    await fake.seedMatch({ parts: [{ pk: 172, name: 'DOOMED-172', image: null }] })
    const created = await send('POST', '/api/stock/', { ...ITEM_BODY, part: '172' })
    const item = String((created.body as unknown as Json[])[0]!.pk)
    const photo = await upload({ model_type: 'stockitem', model_id: item, comment: 'photo' }, file)
    await fake.deletePart('172')
    const late = await upload({ model_type: 'part', model_id: '172', comment: 'late' }, file)
    await fake.deletePart('172')
    for (const { body } of [photo, late]) {
      const path = `/api/attachment/${String(body.pk)}/`
      assert.strictEqual((await send('GET', path)).status, 200)
      await fake.deleteOwnRecord('attachment', String(body.pk))
      assert.deepEqual(await send('GET', path), recordedCase('attachment_read_deleted').response)
    }
  })

  /** A download as the media proxy answers it: status, the headers recorded, and the bytes. */
  async function download(path: string, token?: string) {
    const response = await fetch(`${fake.origin}${path}`, {
      headers: token === undefined ? {} : { authorization: `Token ${token}` },
      redirect: 'manual',
    })
    return {
      status: response.status,
      type: response.headers.get('content-type'),
      disposition: response.headers.get('content-disposition'),
      bytes: Buffer.from(await response.arrayBuffer()),
    }
  }

  function recordedDownload(step: RecordedStep) {
    return {
      status: step.response.status,
      type: step.response.headers?.['content-type'] ?? null,
      disposition: step.response.headers?.['content-disposition'] ?? null,
      bytes: Buffer.from(step.response.bytes_base64 ?? '', 'base64'),
    }
  }

  test('attachment downloads answer as the media proxy recorded, for any valid token', async () => {
    const [, writer, reader, none, unknown] = recordedSteps('sequence_media_proxy_download')
    assert.ok(writer && reader && none && unknown)
    const item = await createItem()
    const file = recordedDownload(writer).bytes
    const uploaded = await upload(
      { model_type: 'stockitem', model_id: String(item), comment: 'download' },
      file,
    )
    const path = String(uploaded.body.attachment)
    assert.deepEqual(await download(path, FAKE_WRITER_TOKEN), recordedDownload(writer))
    assert.deepEqual(await download(path, FAKE_READER_TOKEN), recordedDownload(reader))
    assert.deepEqual(await download(path), recordedDownload(none))
    assert.deepEqual(await download(path, 'unknown-token'), recordedDownload(unknown))
    const [, gone] = recordedSteps('sequence_deleted_attachment_file')
    assert.ok(gone)
    const missing = path.replace(/[^/]+$/, `bench-${randomUUID()}.png`)
    assert.deepEqual(await download(missing, FAKE_WRITER_TOKEN), recordedDownload(gone))
  })

  test('Part image downloads answer as the media proxy recorded', async () => {
    const [, writer, , none] = recordedSteps('sequence_part_image_proxy_download')
    assert.ok(writer && none)
    const path = `/media/part_images/bench-144-${randomUUID()}.png`
    const bytes = recordedDownload(writer).bytes
    await db.pool.query('INSERT INTO fake_part_image(path, part, bytes) VALUES ($1, $2, $3)', [
      path,
      '144',
      bytes,
    ])
    assert.deepEqual(await download(path, FAKE_READER_TOKEN), recordedDownload(writer))
    assert.deepEqual(await download(path), recordedDownload(none))
    const [, gone] = recordedSteps('sequence_deleted_attachment_file')
    assert.ok(gone)
    assert.deepEqual(
      await download(`/media/part_images/bench-144-${randomUUID()}.png`, FAKE_WRITER_TOKEN),
      recordedDownload(gone),
    )
  })

  test('faults: a lost link commits, an unreadable scan, a taken key and a two-row create', async () => {
    const key = `bi1:${randomUUID()}:lost-link`
    const item = await createItem()
    await fake.fault('link_lost')
    await expect(
      send('POST', '/api/barcode/link/', { barcode: key, stockitem: item }),
    ).rejects.toThrow()
    await fake.fault('none')
    assert.strictEqual(
      ((await send('GET', `/api/stock/${item}/`)).body as Json).barcode_hash,
      barcodeHash(key),
    )

    await fake.fault('scan_unreadable')
    assert.strictEqual((await send('POST', '/api/barcode/', { barcode: key })).status, 503)
    await fake.fault('none')

    const taken = `bi1:${randomUUID()}:taken`
    await fake.fault('key_taken')
    const scan = await send('POST', '/api/barcode/', { barcode: taken })
    await fake.fault('none')
    assert.strictEqual(scan.status, 200)
    const owner = Number(((scan.body as Json).stockitem as Json).pk)
    assert.notStrictEqual(owner, item)
    const fresh = await createItem()
    const link = await send('POST', '/api/barcode/link/', { barcode: taken, stockitem: fresh })
    assert.strictEqual(link.status, 400)
    assert.strictEqual(((link.body as Json).stockitem as Json).pk, String(owner))

    const stored = await fake.items()
    await fake.fault('stock_two_rows')
    const twoRows = await send('POST', '/api/stock/', ITEM_BODY)
    await fake.fault('none')
    assert.strictEqual(twoRows.status, 201)
    const listed = (twoRows.body as Json[]).map((row) => String(row.pk))
    const added = (await fake.items()).slice(stored.length).map((row) => String(row.pk))
    assert.strictEqual(listed.length, 2)
    assert.deepEqual(listed, added)
  })

  test('faults: a lost create and a lost upload are stored, and reads can be unavailable', async () => {
    const before = await fake.items()
    await fake.fault('drop_response')
    await expect(send('POST', '/api/stock/', ITEM_BODY)).rejects.toThrow()
    await fake.fault('none')
    const after = await fake.items()
    assert.strictEqual(after.length, before.length + 1)
    const lost = after.at(-1)!

    const attachments = async () =>
      (await db.pool.query('SELECT count(*)::int AS n FROM fake_part_attachment')).rows[0]
        .n as number
    const uploads = await attachments()
    await fake.fault('attachment_drop')
    await expect(
      upload({ model_type: 'stockitem', model_id: lost.pk, comment: 'lost' }, Buffer.from('x')),
    ).rejects.toThrow()
    await fake.fault('none')
    assert.strictEqual(await attachments(), uploads + 1)

    await fake.fault('read_unavailable')
    const unavailable = await send('GET', `/api/stock/${lost.pk}/`)
    await fake.fault('none')
    assert.strictEqual(unavailable.status, 503)
  })

  test('a Part create stores its tags without the tags query, as recorded', async () => {
    const [create, read] = recordedSteps('sequence_part_tag_writes')
    const created = await send('POST', create!.request.path, create!.request.body)
    assert.strictEqual(created.status, 201)
    const createdBody = created.body as Json
    assert.deepEqual(createdBody.tags, (create!.response.body as Json).tags)
    const readBack = (await send('GET', `/api/part/${createdBody.pk}/?tags=true`)).body as Json
    assert.deepEqual(readBack.tags, (read!.response.body as Json).tags)
  })

  test('the earlier behaviour is unchanged: any token, API 300 and a bare stock reply', async () => {
    const other = await isolatedDatabase({ migrate: false })
    const earlier = await inventoryFake(other.pool, 0, false, false, true)
    try {
      const root = await fetch(`${earlier.origin}/api/`, {
        headers: { authorization: 'Token any' },
      })
      assert.deepEqual(await root.json(), {
        server: 'InvenTree',
        version: '0.17.10',
        apiVersion: 300,
      })
      const created = await fetch(`${earlier.origin}/api/stock/`, {
        method: 'POST',
        headers: { authorization: 'Token any' },
        body: JSON.stringify({ part: '29', quantity: '17', location: '43', barcode: 'bi1:a:b' }),
      })
      assert.strictEqual(created.status, 201)
      assert.strictEqual(Array.isArray(await created.json()), false)
    } finally {
      await earlier.close()
      await other.dispose()
    }
  })

  test('migration 0070 admits owned-fake-effects/4 only on build bench-effects/4', async () => {
    const migrated = await isolatedDatabase()
    try {
      const identity = await seedAuthority(migrated.pool)
      const insert = (build: string, origin: string) =>
        migrated.pool.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
          randomUUID(),
          randomUUID(),
          identity.target,
          identity.context,
          origin,
          'manual-owned-fake-1',
          build,
          'owned-fake-effects/4',
        ])
      await expect(insert('bench-effects/3', 'http://127.0.0.1:4398')).rejects.toThrow(
        /executor_deployment_owned_fourth_build/,
      )
      await insert('bench-effects/4', 'http://127.0.0.1:4399')
    } finally {
      await migrated.dispose()
    }
  })

  test("the manual fixture provisions a /4 deployment on the fake's 1.5.0 behaviour", async () => {
    const fixture = await manualFixture({ fourth: true })
    try {
      const deployment = await fixture.db.pool.query(
        'SELECT build, capability, origin FROM executor_deployment WHERE id = $1',
        [fixture.runnerConfig.deploymentId],
      )
      assert.deepEqual(deployment.rows, [
        {
          build: 'bench-effects/4',
          capability: 'owned-fake-effects/4',
          origin: fixture.fake.origin,
        },
      ])
      assert.strictEqual(fixture.runnerConfig.profile.effectsCapability, 'owned-fake-effects/4')
      assert.strictEqual(fixture.runnerConfig.profile.credential, FAKE_WRITER_TOKEN)
      assert.strictEqual(fixture.config.apiKey, FAKE_READER_TOKEN)
      const root = await fetch(`${fixture.fake.origin}/api/`, {
        headers: { authorization: `Token ${FAKE_READER_TOKEN}` },
      })
      assert.deepEqual(await root.json(), recordedCase('api_root').response.body)
      // Capture's observations read the fake through the web's reader token.
      const seeded = await fixture.seedCapture()
      assert.strictEqual(seeded.batch.lots.length, 2)
    } finally {
      await fixture.dispose()
    }
  })
})
