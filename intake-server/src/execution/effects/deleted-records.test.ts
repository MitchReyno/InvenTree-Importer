import { assert, describe, test } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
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
    ['parameter', 'Parameter'],
    ['supplier', 'SupplierPart'],
    ['parameter_fill', 'Parameter'],
    ['parameter_change', 'Parameter'],
    ['add_manufacturer_part', 'ManufacturerPart'],
    ['add_supplier_part', 'SupplierPart'],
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

  const FILE_READS = [
    ['part', 'Part'],
    ['manufacturerpart', 'ManufacturerPart'],
    ['supplierpart', 'SupplierPart'],
    ['stockitem', 'StockItem'],
    ['company', 'Company'],
  ] as const
  for (const [model, gone] of FILE_READS) {
    test(`a provenance file’s read of a ${model} answered as deleted proves that`, () => {
      const read = { kind: 'read', model, pk: '144' }
      const deleted = deletedRecords([reply(read, `No ${gone} matches the given query.`)])
      assert.ok(deleted.has({ model: gone, pk: '144' }))
      assert.lengthOf(deleted.pks, 1)
    })
  }

  test('after each answer, a record is deleted when the last that settles it said so', async () => {
    const asks = [
      { model: 'Part', request: { kind: 'get_part' } },
      { model: 'Part', request: { kind: 'read', model: 'part' } },
      { model: 'StockItem', request: { kind: 'create_stock' } },
      { model: 'StockItem', request: { kind: 'read', model: 'stockitem' } },
      { model: 'SupplierPart', request: { kind: 'supplier' } },
      { model: 'SupplierPart', request: { kind: 'add_supplier_part' } },
    ] as const
    const event = fc.record({
      ask: fc.constantFrom(...asks),
      pk: fc.constantFrom('1', '2'),
      answer: fc.constantFrom('gone', 'there', 'another', 'proxy', 'refused'),
    })
    await check(
      'intake/last-found-deleted',
      'replies',
      [fc.array(event, { minLength: 1, maxLength: 12 })],
      (events) => {
        const replies: RecordReply[] = []
        const last = new Map<string, boolean>()
        for (const { ask, pk, answer } of events) {
          const answers = {
            gone: [404, { detail: `No ${ask.model} matches the given query.` }],
            there: [200, { pk: Number(pk) }],
            another: [200, { pk: 3 }],
            proxy: [404, { detail: 'Not found.' }],
            refused: [403, { detail: 'No permission.' }],
          } as const
          const [status, body] = answers[answer]
          replies.push({
            requestBytes: Buffer.from(JSON.stringify({ ...ask.request, pk })),
            status,
            responseBytes: Buffer.from(JSON.stringify(body)),
          })
          if (answer === 'gone' || answer === 'there') {
            last.set(`${ask.model} ${pk}`, answer === 'gone')
          }
          const deleted = deletedRecords(replies)
          for (const { model } of asks) {
            for (const each of ['1', '2']) {
              const expected = last.get(`${model} ${each}`) ?? false
              assert.strictEqual(deleted.has({ model, pk: each }), expected, `${model} ${each}`)
            }
          }
        }
      },
    )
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

  const ITEM = { model: 'StockItem', pk: '7101' } as const
  const part = (pk: string) => ({ model: 'Part', pk }) as const
  const answer = (request: unknown, status: number, body: unknown): RecordReply => ({
    requestBytes: Buffer.from(JSON.stringify(request)),
    status,
    responseBytes: Buffer.from(JSON.stringify(body)),
  })

  for (const [kind, model, owner, field] of [
    ['get_stock', 'StockItem', 'Part', 'part'],
    ['manufacturer', 'ManufacturerPart', 'Part', 'part'],
    ['manufacturer', 'ManufacturerPart', 'Company', 'manufacturer'],
    ['supplier', 'SupplierPart', 'Part', 'part'],
    ['supplier', 'SupplierPart', 'Company', 'supplier'],
  ] as const) {
    test(`a ${model} goes with the ${owner} it was last seen on`, () => {
      const record = { model, pk: '7101' }
      const gone = (pk: string) =>
        reply(
          { kind: owner === 'Part' ? 'get_part' : 'get_company', pk },
          `No ${owner} matches the given query.`,
        )
      const on = (pk: number) => answer({ kind, pk: '7101' }, 200, { pk: 7101, [field]: pk })
      for (const [name, replies, expected] of [
        ['never seen', [gone('1')], '1'],
        ['seen there, then gone', [on(1), gone('1')], '1'],
        ['moved, then its old one gone', [on(2), gone('1')], null],
        ['seen since', [gone('1'), on(2)], null],
        ['both restored', [gone('1'), on(1)], null],
        ['moved, and the new one gone', [on(2), gone('1'), gone('2')], '2'],
        [
          'seen without its owner',
          [answer({ kind, pk: '7101' }, 200, { pk: 7101 }), gone('1')],
          '1',
        ],
      ] as const) {
        const went = deletedRecords(replies).goneWith(record, { model: owner, pk: '1' })
        assert.deepEqual(went, expected && { model: owner, pk: expected }, name)
      }
    })
  }

  test('an item seen since it was last moved is gone exactly when a look could show it', async () => {
    const event = fc.record({
      what: fc.constantFrom('move', 'delete', 'look_part', 'look_item'),
      pk: fc.constantFrom('1', '2', '3'),
    })
    await check(
      'intake/gone-with-its-part',
      'events',
      [fc.array(event, { minLength: 1, maxLength: 14 })],
      (events) => {
        const parts = new Set(['1', '2', '3'])
        const foundGone = new Set<string>()
        const replies: RecordReply[] = []
        let on = '1'
        let isThere = true
        let isPlaceKnown = true
        for (const { what, pk } of events) {
          if (what === 'move' && isThere && parts.has(pk) && pk !== on) {
            on = pk
            isPlaceKnown = false
          }
          if (what === 'delete') {
            parts.delete(pk)
            isThere &&= on !== pk
          }
          if (what === 'look_part') {
            const request = { kind: 'get_part', pk }
            const there = parts.has(pk)
            replies.push(there ? answer(request, 200, { pk: Number(pk) }) : reply(request, NO_PART))
            if (!there) {
              foundGone.add(pk)
            }
          }
          if (what === 'look_item' && isThere) {
            const body = { pk: 7101, part: Number(on) }
            replies.push(answer({ kind: 'get_stock', pk: '7101' }, 200, body))
            isPlaceKnown = true
          }
          if (isPlaceKnown) {
            const gone = deletedRecords(replies).goneWith(ITEM, part('1'))
            assert.deepEqual(gone, !isThere && foundGone.has(on) ? part(on) : null)
          }
        }
      },
    )
  })
})
