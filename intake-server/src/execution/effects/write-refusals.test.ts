import { assert, describe, test } from 'vitest'
import { recordingsOf } from '#test/support/inventree-recordings.ts'
import { barcodeTaken, writeRefused } from './write-refusals.ts'

const CREATES = [
  'create_stock',
  'create_part',
  'parameter',
  'manufacturer',
  'supplier',
  'create_location',
  'create_company',
  'create_category',
  'create_template',
  'create_category_link',
  'create_manufacturer',
  'parameter_fill',
  'add_manufacturer_part',
  'add_supplier_part',
  'stock_note',
  'create_order',
  'order_note',
]
const UPLOADS = ['part_attachment', 'datasheet_fill', 'stock_attachment', 'manufacturer_datasheet']
const ACTIONS = ['issue_order', 'complete_order']
const UPDATES = ['part_image', 'link_stock_barcode', 'stock_tags', 'parameter_change']

const reply = (status: number, body: string) => ({
  outcome: 'response',
  status,
  responseBytes: Buffer.from(body),
})
const REFUSED = reply(400, '{"units":["Invalid physical unit"]}')

describe('write-refusals', () => {
  test('a retained 400 refuses each create and update, and never an upload or an order’s line', () => {
    assert.deepEqual(
      [...CREATES, 'create_order_line', ...UPLOADS, ...UPDATES, ...ACTIONS].filter((kind) =>
        writeRefused(kind, [REFUSED]),
      ),
      [...CREATES, ...UPDATES, ...ACTIONS],
    )
  })

  for (const [name, sent] of [
    ['401', reply(401, '{"detail":"Invalid token"}')],
    ['403', reply(403, '{"detail":"Not allowed"}')],
    ['404', reply(404, '{"detail":"Not found"}')],
    ['429', reply(429, '{"detail":"Throttled"}')],
    ['500', reply(500, '{"error":"Server error"}')],
    ['a proxy’s page', reply(400, '<html>Bad Request</html>')],
    ['a reply naming a record', reply(400, '{"pk":41,"data":["bad"]}')],
    ['a list', reply(400, '["bad"]')],
    ['a body too large to keep', { outcome: 'response', status: 400, responseBytes: null }],
    ['a lost reply', { outcome: 'transport_loss', status: null, responseBytes: null }],
    ['a send a crash interrupted', { outcome: null, status: null, responseBytes: null }],
  ] as const) {
    test(`${name} proves nothing about what was stored`, () => {
      assert.isFalse(writeRefused('create_part', [sent]))
    })
  }

  test('one lost send among refusals, or none sent at all, isn’t a refusal', () => {
    const lost = { outcome: 'transport_loss', status: null, responseBytes: null }

    assert.isFalse(writeRefused('create_part', [lost, REFUSED]))
    assert.isFalse(writeRefused('create_part', []))
  })

  test('a kind with no entry is never refused', () => {
    assert.isFalse(writeRefused('unlisted', [REFUSED]))
  })

  test('a receive refused for its barcode is known in both of InvenTree’s wordings', () => {
    const { sequenceNamed } = recordingsOf('1.7.8')
    const refusal = (name: string, step: number) =>
      reply(400, JSON.stringify(sequenceNamed(name).steps[step]!.response.body))
    assert.isTrue(barcodeTaken(refusal('sequence_receive', 6)))
    assert.isTrue(barcodeTaken(refusal('sequence_receive_twice_at_once', 1)))
    for (const other of [
      refusal('sequence_order_issue', 0),
      reply(500, '{"barcode":["Barcode is already in use"]}'),
      reply(400, '<html>'),
      { outcome: 'transport_loss', status: null, responseBytes: null },
    ]) {
      assert.isFalse(barcodeTaken(other))
    }
  })
})
