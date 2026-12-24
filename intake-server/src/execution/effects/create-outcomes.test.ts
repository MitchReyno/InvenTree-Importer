import { assert, describe, test } from 'vitest'
import { canLoseRecord, createRefused } from './create-outcomes.ts'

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
]
const UPLOADS = ['part_attachment', 'datasheet_fill', 'stock_attachment']
const NAMED = ['part_image', 'link_stock_barcode', 'stock_tags']

const reply = (status: number, body: string) => ({
  outcome: 'response',
  status,
  responseBytes: Buffer.from(body),
})
const REFUSED = reply(400, '{"units":["Invalid physical unit"]}')

describe('create-outcomes', () => {
  test('a retained 400 refuses each create, and never an upload or an update', () => {
    assert.deepEqual(
      [...CREATES, ...UPLOADS, ...NAMED].filter((kind) => createRefused(kind, [REFUSED])),
      CREATES,
    )
  })

  for (const [name, sent] of [
    ['401', reply(401, '{"detail":"Invalid token"}')],
    ['403', reply(403, '{"detail":"Not allowed"}')],
    ['404', reply(404, '{"detail":"Not found"}')],
    ['429', reply(429, '{"detail":"Throttled"}')],
    ['500', reply(500, '{"error":"Server error"}')],
    ['a proxy’s page', reply(400, '<html>Bad Request</html>')],
    ['a list', reply(400, '["bad"]')],
    ['a body too large to keep', { outcome: 'response', status: 400, responseBytes: null }],
    ['a lost reply', { outcome: 'transport_loss', status: null, responseBytes: null }],
    ['a send a crash interrupted', { outcome: null, status: null, responseBytes: null }],
  ] as const) {
    test(`${name} proves nothing about the record`, () => {
      assert.isFalse(createRefused('create_part', [sent]))
    })
  }

  test('one lost send among refusals, or none sent at all, isn’t a refusal', () => {
    const lost = { outcome: 'transport_loss', status: null, responseBytes: null }

    assert.isFalse(createRefused('create_part', [lost, REFUSED]))
    assert.isFalse(createRefused('create_part', []))
  })

  test('only a write that names no record can lose one', () => {
    assert.deepEqual([...CREATES, ...UPLOADS, ...NAMED].filter(canLoseRecord), [
      ...CREATES,
      ...UPLOADS,
    ])
    assert.isFalse(canLoseRecord('unlisted'))
  })
})
