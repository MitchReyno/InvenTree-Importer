import { assert, describe, test } from 'vitest'
import { caseNamed, objectBody } from '#test/support/inventree-recordings.ts'
import {
  classifyScan,
  conflictOwner,
  itemBarcodeHash,
  itemReadSpecification,
  keyHash,
  scanSpecification,
} from './stock-scan.ts'

const hit = caseNamed('barcode_scan_hit')
const miss = caseNamed('barcode_scan_miss')
const { barcode } = hit.request.body as { barcode: string }
const json = (value: unknown) => Buffer.from(JSON.stringify(value))

/** What a scan of the recorded key proves when it answers `change` over a recorded reply. */
const scan = (step: typeof hit, change: object = {}, status = step.response.status) =>
  classifyScan(status, json({ ...objectBody(step), ...change }), barcode)

describe('stock-scan', () => {
  test('the recorded replies prove an owner, or that there is none', () => {
    assert.deepEqual(scan(hit), { kind: 'owner', pk: '5' })
    assert.deepEqual(scan(miss), { kind: 'unowned' })
  })

  test('anything but a recorded shape proves nothing', () => {
    const unreadable = { kind: 'unreadable' } as const
    const other = { barcode_data: 'other', barcode_hash: keyHash('other') }

    for (const [step, change, status] of [
      [miss, {}, 404],
      [miss, { error: 'Not found' }, 400],
      [miss, { plugin: 'InvenTreeBarcode' }, 400],
      [miss, { detail: 'more' }, 400],
      [miss, other, 400],
      [miss, { barcode_hash: keyHash('other') }, 400],
      [hit, {}, 400],
      [hit, { plugin: 'Other' }, 200],
      [hit, { part: { pk: 5 } }, 200],
      [hit, { stockitem: { pk: 0 } }, 200],
      [hit, { stockitem: null }, 200],
      [hit, other, 200],
    ] as const) {
      assert.deepEqual(scan(step, change, status), unreadable, JSON.stringify([change, status]))
    }
    assert.deepEqual(classifyScan(null, null, barcode), unreadable)
    assert.deepEqual(classifyScan(200, Buffer.from('<html>'), barcode), unreadable)
  })

  test('a specification is read back only as its own kind', () => {
    const read = { kind: 'get_stock', step: 'before_link', pk: '5' }
    const key = { kind: 'scan_key', step: 'read_back', barcode }

    assert.deepEqual(scanSpecification(json(key)), key as ReturnType<typeof scanSpecification>)
    assert.deepEqual(
      itemReadSpecification(json(read)),
      read as ReturnType<typeof itemReadSpecification>,
    )
    assert.isNull(scanSpecification(json(read)))
    assert.isNull(itemReadSpecification(json(key)))
    assert.isNull(scanSpecification(json({ kind: 'scan_key' })))
    assert.isNull(itemReadSpecification(Buffer.from('')))
  })

  test('a conflict names the owner a scan or an item read found', () => {
    assert.strictEqual(conflictOwner(json(objectBody(hit))), '5')
    assert.strictEqual(conflictOwner(json({ pk: 7, barcode_hash: '' })), '7')
    assert.isNull(conflictOwner(json(objectBody(miss))))
    assert.isNull(conflictOwner(Buffer.from('x')))
  })

  test("an item's hash is read only from a clear reply about that item", () => {
    const hash = keyHash(barcode)
    const read = (value: object, status = 200) => itemBarcodeHash(status, json(value), '5')

    assert.strictEqual(read({ pk: 5, barcode_hash: hash }), hash)
    assert.strictEqual(read({ pk: 5, barcode_hash: '' }), '')
    assert.isNull(read({ pk: 6, barcode_hash: hash }))
    assert.isNull(read({ pk: 5, barcode_hash: 'x' }))
    assert.isNull(read({ pk: 5 }))
    assert.isNull(read({ pk: 5, barcode_hash: hash }, 404))
    assert.isNull(itemBarcodeHash(200, null, '5'))
  })
})
