import { assert, describe, test } from 'vitest'
import { deletedRecords, type RecordReply } from './deleted-records.ts'

describe('deleted-records', () => {
  function reply(request: unknown, detail: string, status = 404): RecordReply {
    return {
      requestBytes: Buffer.from(JSON.stringify(request)),
      status,
      responseBytes: Buffer.from(JSON.stringify({ detail })),
    }
  }
  const NO_PART = 'No Part matches the given query.'
  const NO_ITEM = 'No StockItem matches the given query.'

  for (const kind of ['get_part', 'get_tagged_part', 'create_part']) {
    test(`a ${kind} read answered as deleted proves that Part deleted, and no other record`, () => {
      const deleted = deletedRecords([reply({ kind, pk: '144' }, NO_PART)])
      assert.ok(deleted.has({ model: 'Part', pk: '144' }))
      assert.ok(!deleted.has({ model: 'Part', pk: '145' }))
      assert.ok(!deleted.has({ model: 'StockItem', pk: '144' }))
      assert.ok(!deleted.has(null))
    })
  }

  for (const kind of ['get_stock', 'get_tagged_stock', 'create_stock']) {
    test(`a ${kind} read answered as deleted proves that stock item deleted`, () => {
      const deleted = deletedRecords([reply({ kind, step: 'effect_parent', pk: '7101' }, NO_ITEM)])
      assert.ok(deleted.has({ model: 'StockItem', pk: '7101' }))
    })
  }

  for (const [kind, model] of [
    ['manufacturer', 'ManufacturerPart'],
    ['get_location', 'StockLocation'],
    ['create_location', 'StockLocation'],
    ['get_category', 'PartCategory'],
    ['create_category', 'PartCategory'],
    ['get_parameter_template', 'ParameterTemplate'],
    ['create_template', 'ParameterTemplate'],
    ['get_category_parameter', 'PartCategoryParameterTemplate'],
    ['create_category_link', 'PartCategoryParameterTemplate'],
    ['get_company', 'Company'],
    ['create_manufacturer', 'Company'],
  ] as const) {
    test(`a ${kind} read answered as deleted proves that record deleted`, () => {
      const deleted = deletedRecords([
        reply({ kind, pk: '9102' }, `No ${model} matches the given query.`),
      ])
      assert.ok(deleted.has({ model, pk: '9102' }))
      assert.ok(!deleted.has({ model: 'Part', pk: '9102' }))
    })
  }

  test('a later read that has the record shows it isn’t deleted, and an earlier one doesn’t', () => {
    const gone = reply({ kind: 'get_part', pk: '144' }, NO_PART)
    const answered = (pk: number, status = 200): RecordReply => ({
      requestBytes: Buffer.from(JSON.stringify({ kind: 'get_tagged_part', pk: '144' })),
      status,
      responseBytes: Buffer.from(JSON.stringify({ pk })),
    })
    const page = { ...answered(144), responseBytes: Buffer.from('<html>') }
    for (const [replies, pks] of [
      [[gone, answered(144)], []],
      [[answered(144), gone], ['144']],
      [[gone, answered(144), gone], ['144']],
      [[gone, answered(145)], ['144']],
      [[gone, answered(144, 206)], ['144']],
      [[gone, page], ['144']],
    ] as const) {
      const deleted = deletedRecords(replies)
      assert.deepEqual(deleted.pks, [...pks])
      assert.strictEqual(deleted.has({ model: 'Part', pk: '144' }), pks.length > 0)
    }
  })

  const UNPROVING: [string, RecordReply][] = [
    ['another model’s 404', reply({ kind: 'get_part', pk: '144' }, NO_ITEM)],
    ['the unknown-route 404', reply({ kind: 'get_part', pk: '144' }, 'API endpoint not found')],
    ['another status', reply({ kind: 'get_part', pk: '144' }, NO_PART, 403)],
    ['an attachment read', reply({ kind: 'get_part_attachment', pk: '144' }, NO_PART)],
    ['a request naming no PK', reply({ kind: 'create_part', body: {} }, NO_PART)],
    [
      'a 404 too large to keep',
      { ...reply({ kind: 'get_part', pk: '144' }, NO_PART), responseBytes: null },
    ],
  ]
  for (const [name, unproving] of UNPROVING) {
    test(`${name} proves nothing`, () => {
      assert.ok(!deletedRecords([unproving]).has({ model: 'Part', pk: '144' }))
    })
  }
})
