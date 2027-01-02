import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { canonical } from '@invimport/contracts/json'
import { stockCreateWire } from '#/execution/effects/stock-line-details.ts'
import { INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import { inventoryTransport, type TargetProfile } from './transport.ts'

useSystemClock()

const binding = { targetId: 'target', contextId: 'context' }
const PROFILES = {
  'owned-fake-effects/5': { kind: 'owned-disposable', origin: 'http://127.0.0.1:4399' },
  'inventree-effects/2': {
    kind: 'designated-inventree',
    origin: 'https://inventory.example',
    designatedOrigin: 'https://inventory.example',
  },
} as const
type Capability = keyof typeof PROFILES

/** The capability's transport, recording every request instead of sending it. */
function recording(
  effectsCapability: Capability | undefined,
  answer?: typeof fetch,
  target: (typeof PROFILES)[Capability] = PROFILES[effectsCapability ?? 'owned-fake-effects/5'],
) {
  const calls: string[] = []
  const send: typeof fetch = async (url, init) => {
    const { pathname, search } = new URL(String(url))
    const body = typeof init?.body === 'string' ? ` ${init.body}` : ''
    calls.push(`${init?.method} ${pathname}${search}${body}`)
    return answer?.(url, init) ?? new Response('{}', { status: 200 })
  }
  const profile = {
    ...binding,
    ...target,
    protectedOrigins: ['https://protected.invalid'],
    credential: 'synthetic-writer',
    effectsCapability,
  } as TargetProfile
  return { calls, transport: inventoryTransport(profile, send) }
}

/** Profiles that may write nothing: one with no capability, and each with the other kind's. */
const unentitled = () => [
  recording(undefined),
  recording('inventree-effects/2', undefined, PROFILES['owned-fake-effects/5']),
  recording('owned-fake-effects/5', undefined, PROFILES['inventree-effects/2']),
]

const PLAIN = { part: '1', quantity: '2.5', location: '3' }
const DETAILS = {
  batch: '9402',
  packaging: 'Tube, sealed',
  status: '50',
  purchase_price: '0.35',
  purchase_price_currency: 'AUD',
}

describe('transport-effects', () => {
  test('an item is read with its tags, and an update replaces them and nothing else', async () => {
    for (const capability of ['owned-fake-effects/5', 'inventree-effects/2'] as const) {
      const { calls, transport } = recording(capability)
      await transport.readTaggedStock(binding, '812')
      await transport.sendStockTags(binding, '812', ['NOS', 'nsn:5961-00-123-4567'])
      assert.deepEqual(calls, [
        'GET /api/stock/812/?tags=true',
        'PATCH /api/stock/812/?tags=true {"tags":["NOS","nsn:5961-00-123-4567"]}',
      ])
    }
  })

  test('a Part’s newest stock is one page of its own items, not its variants’', async () => {
    const { calls, transport } = recording('inventree-effects/2')

    await transport.listNewestStock(binding, {
      part: '29',
      createdAfter: '2026-01-02',
      offset: 25,
    })

    assert.deepEqual(calls, [
      'GET /api/stock/?part=29&include_variants=false&created_after=2026-01-02' +
        '&ordering=-creation_date&limit=25&offset=25',
    ])
    for (const input of [
      { part: '29&location=1', createdAfter: '2026-01-02', offset: 0 },
      { part: '29', createdAfter: '2026-01-02', offset: -1 },
      { part: '29', createdAfter: '2026-01-02&location=1', offset: 0 },
    ]) {
      await expect(transport.listNewestStock(binding, input)).rejects.toThrow(
        'list_operation_refused',
      )
    }
    assert.lengthOf(calls, 1)
  })

  test('no effect is sent or read back without the capability its profile’s kind holds', async () => {
    const type = 'multipart/form-data; boundary=bench-0a'
    const body = Buffer.from('file')
    for (const { calls, transport } of unentitled()) {
      const asks = {
        tagged: () => transport.readTaggedStock(binding, '812'),
        tags: () => transport.sendStockTags(binding, '812', ['NOS']),
        note: () => transport.sendSupported(binding, 'stock_note', JSON.stringify(NOTE)),
        readNote: () => transport.readSupported(binding, 'stock_note', '9'),
        stock: () => transport.sendSupported(binding, 'create_stock', canonical(PLAIN)),
        parameter: () => transport.sendParameterChange(binding, '5501', '{}'),
        maker: () => transport.sendSupported(binding, 'add_manufacturer_part', '{}'),
        supplier: () => transport.sendSupported(binding, 'add_supplier_part', '{}'),
        partFile: () => transport.sendPartAttachment(binding, body, type),
        datasheet: () => transport.sendManufacturerDatasheet(binding, body, type),
        recordFile: () => transport.sendRecordFile(binding, body, type),
      }
      for (const [name, ask] of Object.entries(asks)) {
        await expect(ask(), name).rejects.toThrow(
          /^(effects_capability|effects_read|part_attachment_send|stock_tags_read|tagged_stock_read)_refused$/,
        )
      }
      assert.isEmpty(calls)
    }
  })

  test('no tags, too many, one named twice or a PK InvenTree cannot hold are refused unsent', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')
    const many = Array.from({ length: 33 }, (_, index) => `tag ${index}`)
    for (const tags of [[], many, ['NOS', 'nos'], ['a\nb'], ['']]) {
      await expect(transport.sendStockTags(binding, '812', tags)).rejects.toThrow(
        /stock_tags_send_refused/,
      )
    }
    for (const pk of ['0', '-1', '1/../2', '']) {
      await expect(transport.sendStockTags(binding, pk, ['NOS'])).rejects.toThrow(/refused/)
      await expect(transport.readTaggedStock(binding, pk)).rejects.toThrow(/refused/)
    }
    assert.deepEqual(calls, [])
  })

  const NOTE = {
    model_type: 'stockitem',
    model_id: 812,
    title: 'Import notes',
    content: '<p>Bent lead</p>',
  }

  test('a note goes on one stock item, and is read by its own ID', async () => {
    const { calls, transport } = recording('inventree-effects/2')
    await transport.sendSupported(binding, 'stock_note', JSON.stringify(NOTE))
    await transport.readSupported(binding, 'stock_note', '9')
    assert.deepEqual(calls, [`POST /api/note/ ${JSON.stringify(NOTE)}`, 'GET /api/note/9/'])
  })

  test('a note on another model, or with another title or field is refused unsent', async () => {
    const { calls, transport } = recording('inventree-effects/2')
    for (const change of [
      { model_type: 'part' },
      { model_id: '812' },
      { model_id: 0 },
      { title: 'Other' },
      { content: '' },
      { primary: true },
    ]) {
      const body = JSON.stringify({ ...NOTE, ...change })
      await expect(transport.sendSupported(binding, 'stock_note', body), body).rejects.toThrow(
        'stock_note_refused',
      )
    }
    assert.isEmpty(calls)
  })

  test('a stock create carries its details, its status as a number', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')
    await transport.sendSupported(
      binding,
      'create_stock',
      stockCreateWire({ ...PLAIN, ...DETAILS }),
    )
    const sent = JSON.parse(calls[0]!.replace('POST /api/stock/ ', '')) as unknown
    assert.deepEqual(sent, { ...PLAIN, ...DETAILS, status: 50 })
  })

  test('tags or another field in a stock create are refused unsent', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')
    for (const field of [
      'notes',
      'tags',
      'serial_numbers',
      'status_custom_key',
      'delete_on_deplete',
    ]) {
      const body = canonical({ ...PLAIN, [field]: 'x' })
      await expect(transport.sendSupported(binding, 'create_stock', body), field).rejects.toThrow(
        /stock_create_fields_refused/,
      )
    }
    assert.isEmpty(calls)
  })

  test('a changed parameter replaces one row’s value, and company parts go to their own lists', async () => {
    for (const capability of ['owned-fake-effects/5', 'inventree-effects/2'] as const) {
      const { calls, transport } = recording(capability)
      await transport.sendParameterChange(binding, '5501', '{"data":"1%"}')
      await transport.sendSupported(binding, 'add_manufacturer_part', '{"part":"144"}')
      await transport.sendSupported(binding, 'add_supplier_part', '{"part":"144"}')
      assert.deepEqual(calls, [
        'PATCH /api/parameter/5501/ {"data":"1%"}',
        'POST /api/company/part/manufacturer/ {"part":"144"}',
        'POST /api/company/part/ {"part":"144"}',
      ])
    }
  })

  test('a manufacturer part’s file goes to the attachments', async () => {
    const type = 'multipart/form-data; boundary=bench-0a'
    const body = Buffer.from('file')
    for (const capability of ['owned-fake-effects/5', 'inventree-effects/2'] as const) {
      const { calls, transport } = recording(capability)
      await transport.sendManufacturerDatasheet(binding, body, type)
      assert.deepEqual(calls, ['POST /api/attachment/'])
    }
    const { calls, transport } = recording('owned-fake-effects/5')
    await expect(
      transport.sendManufacturerDatasheet(binding, body, 'application/json'),
    ).rejects.toThrow(/manufacturer_datasheet_send_refused/)
    // It is a file, so the JSON route never takes it.
    await expect(transport.sendSupported(binding, 'manufacturer_datasheet', '{}')).rejects.toThrow()
    assert.isEmpty(calls)
  })

  test('a change to no row is refused unsent', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')
    for (const pk of ['0', '', '5501/../1', '9223372036854775808']) {
      await expect(transport.sendParameterChange(binding, pk, '{}')).rejects.toThrow(
        /parameter_change_send_refused/,
      )
    }
    assert.isEmpty(calls)
  })

  test('a round’s own file goes to the attachments, as a bounded form', async () => {
    const type = 'multipart/form-data; boundary=bench-0a'
    const body = Buffer.from('file')
    for (const capability of ['owned-fake-effects/5', 'inventree-effects/2'] as const) {
      const { calls, transport } = recording(capability)
      await transport.sendRecordFile(binding, body, type)
      assert.deepEqual(calls, ['POST /api/attachment/'])
    }
    const { calls, transport } = recording('owned-fake-effects/5')
    const large = Buffer.alloc(INVENTREE_UPLOAD_LIMIT_BYTES + 8193)
    for (const [bytes, contentType] of [
      [body, 'application/json'],
      [large, type],
    ] as const) {
      await expect(transport.sendRecordFile(binding, bytes, contentType)).rejects.toThrow(
        /record_file_send_refused/,
      )
    }
    assert.isEmpty(calls)
  })

  test('a file as large as InvenTree takes has time for a slow link, and nothing else waits longer', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { transport } = recording('owned-fake-effects/5', (_url, init) => {
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('timed out')))
      })
    })
    const type = 'multipart/form-data; boundary=bench-0a'
    const file = { pk: '7', partPk: '9101', path: '/media/attachments/purchaseorder/9101/e.zip' }
    const large = Buffer.alloc(INVENTREE_UPLOAD_LIMIT_BYTES)
    for (const [ask, seconds] of [
      [() => transport.sendRecordFile(binding, large, type), 25],
      [() => transport.readPartAttachmentFile(binding, file), 25],
      [() => transport.readPartAttachmentMetadata(binding, '7'), 5],
    ] as const) {
      const asked = ask()
      assert.deepEqual(
        manual.pendingTimers().map(({ at }) => at - manual.clock.now()),
        [seconds * 1000],
      )
      const refused = expect(asked).rejects.toThrow('timed out')
      manual.advance(seconds * 1000)
      await refused
    }
  })

  test('a record’s newest files are one page of its own attachments', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')

    await transport.listNewestAttachments(binding, 'supplierpart', '9101')

    assert.deepEqual(calls, [
      'GET /api/attachment/?model_type=supplierpart&model_id=9101' +
        '&ordering=-upload_date&limit=100&offset=0',
    ])
    for (const pk of ['0', '', '9101&model_type=part', '9223372036854775808']) {
      await expect(transport.listNewestAttachments(binding, 'part', pk)).rejects.toThrow(/refused/)
    }
    assert.lengthOf(calls, 1)
  })
})
