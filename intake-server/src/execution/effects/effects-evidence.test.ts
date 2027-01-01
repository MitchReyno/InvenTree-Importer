import { assert, describe, test } from 'vitest'
import {
  attributedPks,
  differingFields,
  fieldsMatch,
  replyRules,
  sameDecimal,
  supportedResponseEvidence,
} from './effects-evidence.ts'

const real = replyRules('bench-effects-plan/4', 'create_part')

const CHECKED = { certainty: 'confirmed' } as const

describe('effects-evidence', () => {
  test('every readable PK is kept once, whatever stands beside it', () => {
    assert.deepEqual(attributedPks([{ pk: 5 }, null, { pk: 'x' }, { pk: '6' }, [], { pk: 5 }]), [
      '5',
      '6',
    ])
    assert.deepEqual(attributedPks({ pk: 5 }), ['5'])
    assert.deepEqual(attributedPks('5'), [])
  })

  test('only a /4 or /5 stock create answers with a list, and its verification does not', () => {
    const rules = (version: string, kind: string, checked?: { certainty: 'confirmed' }) =>
      Object.values(replyRules(version, kind, checked))

    assert.deepEqual(rules('bench-effects-plan/4', 'create_stock'), [true, true])
    assert.deepEqual(rules('bench-effects-plan/5', 'create_stock'), [true, true])
    assert.deepEqual(rules('bench-effects-plan/4', 'create_stock', CHECKED), [true, false])
    assert.deepEqual(rules('bench-effects-plan/4', 'create_part'), [true, false])
    assert.deepEqual(rules('bench-effects-plan/3', 'create_stock'), [false, false])
  })

  test('a number and a quantity match as decimals, never loosely', () => {
    for (const [observed, expected] of [
      [7, '7'],
      ['7.000000', '7'],
      ['007.50', '7.5'],
      [0.5, '0.50'],
      ['0', '0.0'],
    ] as const) {
      assert.isTrue(sameDecimal(observed, expected), `${observed}`)
    }
    for (const [observed, expected] of [
      [70, '7'],
      ['7.01', '7'],
      ['-7', '7'],
      ['7e0', '7'],
      ['', '0'],
      [null, '0'],
      [Number.NaN, '0'],
    ] as const) {
      assert.isFalse(sameDecimal(observed, expected), `${observed}`)
    }
  })

  test('each sent field must read back; what InvenTree never returns is not compared', () => {
    const body = { name: 'R1', category: '5', copy_category_parameters: false, link: null }
    const row = { name: 'R1', category: 5, link: null, extra: 1 }

    assert.isTrue(fieldsMatch(row, body))
    assert.isFalse(fieldsMatch({ ...row, name: 'R2' }, body))
    assert.isFalse(fieldsMatch({ name: 'R1', category: 5 }, body))
    assert.isFalse(fieldsMatch([row], body))
    assert.isTrue(fieldsMatch({ image: '/media/a.png' }, { image: true }))
    assert.isFalse(fieldsMatch({ image: '' }, { image: true }))
    assert.isFalse(fieldsMatch({ image: null }, { image: true }))
  })

  test('the fields that differ are named, one it lacks among them', () => {
    const body = { name: 'R1', category: '5', copy_category_parameters: false, units: 'ohm' }

    assert.deepEqual(differingFields({ name: 'R2', category: 5 }, body), ['name', 'units'])
    assert.deepEqual(differingFields({ name: 'R1', category: 5, units: 'ohm' }, body), [])
  })

  test("InvenTree's own spelling of a quantity or model matches only for /4", () => {
    const body = { quantity: '7', model_type: 'part' }
    const row = { quantity: 7.0, model_type: 'part.part' }

    assert.isTrue(fieldsMatch(row, body, real))
    assert.isFalse(fieldsMatch(row, body))
    assert.isFalse(fieldsMatch({ ...row, model_type: 'part' }, body, real))
    assert.isTrue(fieldsMatch({ quantity: '7.0' }, { quantity: '7' }, real))
    assert.isFalse(fieldsMatch({ quantity: '7.0' }, { quantity: '7' }))
  })

  test('a location is no difference on an item sent with none, as its Part may have a default', () => {
    const rules = replyRules('bench-effects-plan/4', 'create_stock', CHECKED)
    const unplaced = { part: '5', location: null }

    assert.isTrue(fieldsMatch({ part: 5, location: 12 }, unplaced, rules))
    assert.isTrue(fieldsMatch({ part: 5, location: null }, unplaced, rules))
    assert.deepEqual(differingFields({ part: 6, location: 12 }, unplaced, rules), ['part'])
    assert.deepEqual(differingFields({ part: 5 }, unplaced, rules), ['location'])
    assert.isFalse(fieldsMatch({ part: 5, location: 12 }, { part: '5', location: '43' }, rules))
    assert.isFalse(fieldsMatch({ part: 5, location: 12 }, unplaced), 'earlier plans compare it')
  })

  test('an order known to be ours may be edited, and one that may be ours is told by its tag', () => {
    const version = 'bench-effects-plan/5'
    const sent = {
      supplier: '602',
      supplier_reference: 'SO-1',
      creation_date: '2026-12-01',
      description: 'Bags',
      tags: ['bench-order-1'],
    }
    const plain = { supplier: 602, supplier_reference: 'SO-1', creation_date: '2026-12-01' }
    const differs = (row: object, certainty: 'confirmed' | 'unknown') =>
      differingFields(
        { ...plain, ...row },
        sent,
        replyRules(version, 'create_order', { certainty }),
      )

    assert.deepEqual(differs({}, 'confirmed'), [])
    assert.deepEqual(differs({ supplier_reference: 'SO-2', creation_date: null }, 'confirmed'), [])
    assert.deepEqual(differs({ supplier: 603 }, 'confirmed'), ['supplier'])
    assert.deepEqual(differs({ tags: sent.tags, description: 'Boxes' }, 'unknown'), [])
    assert.deepEqual(differs({ tags: [] }, 'unknown'), ['tags'])
    assert.deepEqual(differs({ tags: sent.tags, supplier_reference: 'SO-2' }, 'unknown'), [
      'supplier_reference',
    ])
  })

  test('a checkbox’s value is compared as InvenTree stores it, only for /4', () => {
    const row = { data: 'True', template_detail: { checkbox: true } }

    assert.isTrue(fieldsMatch(row, { data: 'Yes' }, real))
    assert.isFalse(fieldsMatch(row, { data: 'No' }, real))
    assert.isFalse(fieldsMatch(row, { data: 'Yes' }))
  })

  test('stock details read back as InvenTree answers them: a number for status and price', () => {
    const rules = replyRules('bench-effects-plan/5', 'create_stock')
    const body = {
      batch: '9402',
      status: '50',
      purchase_price: '1234567890123.123456',
      purchase_price_currency: 'AUD',
    }
    const row = { ...body, status: 50, purchase_price: Number(body.purchase_price) }

    assert.isTrue(fieldsMatch(row, body, rules))
    assert.isTrue(fieldsMatch({ ...row, purchase_price: body.purchase_price }, body, rules))
    for (const other of [
      { status: 10 },
      { status: null },
      { purchase_price: 1234567890124 },
      { purchase_price: null },
      { purchase_price_currency: 'USD' },
      { batch: '' },
    ]) {
      assert.isFalse(fieldsMatch({ ...row, ...other }, body, rules), JSON.stringify(other))
    }
  })

  test('a create is confirmed by its status, one PK and the fields sent', () => {
    const evidence = (value: unknown, status = 201, rules?: typeof real) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      return supportedResponseEvidence(status, Buffer.from(text), { name: 'R1' }, 201, rules)
    }
    const row = { pk: 5, name: 'R1' }

    assert.deepEqual(evidence(row), { pks: ['5'], confirmed: true })
    assert.deepEqual(evidence(row, 200), { pks: ['5'], confirmed: false })
    assert.deepEqual(evidence({ pk: 5, name: 'other' }), { pks: ['5'], confirmed: false })
    assert.deepEqual(evidence([row]), { pks: ['5'], confirmed: false })
    // A number past exact range makes the reply uncertain, but the record is still attributed.
    assert.deepEqual(evidence('{"pk":5,"name":"R1","size":9007199254740993}'), {
      pks: ['5'],
      confirmed: false,
    })
    assert.throws(() => evidence('{"pk":5,"pk":6}'), 'duplicate_json_key')
  })

  test('a list reply confirms only as exactly one row', () => {
    const list = replyRules('bench-effects-plan/4', 'create_stock')
    const evidence = (value: unknown) =>
      supportedResponseEvidence(201, Buffer.from(JSON.stringify(value)), { batch: 'B' }, 201, list)
    const row = { pk: 5, batch: 'B' }

    assert.isTrue(evidence([row]).confirmed)
    assert.deepEqual(evidence([]), { pks: [], confirmed: false })
    assert.deepEqual(evidence([row, { pk: 6, batch: 'B' }]), { pks: ['5', '6'], confirmed: false })
    assert.isFalse(evidence([row, {}]).confirmed)
    assert.isFalse(evidence(row).confirmed)
  })
})
