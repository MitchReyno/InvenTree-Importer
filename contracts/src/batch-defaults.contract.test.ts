import { assert, describe, test } from 'vitest'
import { conforms } from './index.ts'

const SUPPLIER = { pk: '7', label: 'Example Supplies', status: 'found' }

describe('batch-defaults', () => {
  test('a default is a record as it was last read, or none', () => {
    const defaults = (supplier: unknown) =>
      conforms('BatchDefaults', { revision: '0', location: null, supplier })

    assert.isTrue(defaults(null))
    assert.isTrue(defaults(SUPPLIER))
    assert.isTrue(defaults({ pk: '7', label: null, status: 'unavailable' }))
    assert.isFalse(defaults({ ...SUPPLIER, status: 'deleted' }))
    assert.isFalse(defaults({ ...SUPPLIER, pk: '0' }))
    assert.isFalse(defaults({ ...SUPPLIER, label: '' }))
  })

  test('a save names both defaults and the revision it was made from', () => {
    const update = { expected_revision: '0', location_pk: '4', supplier_pk: null }
    const { supplier_pk: _supplier, ...partial } = update

    assert.isTrue(conforms('BatchDefaultsUpdate', update))
    assert.isFalse(conforms('BatchDefaultsUpdate', partial))
    assert.isFalse(conforms('BatchDefaultsUpdate', { ...update, location_pk: 4 }))
  })

  test('a notice says which default a new batch went without, and why', () => {
    const notice = { field: 'location', code: 'default_not_found' }

    assert.isTrue(conforms('CaptureCreationNotice', notice))
    assert.isFalse(conforms('CaptureCreationNotice', { ...notice, field: 'quantity' }))
    assert.isFalse(conforms('CaptureCreationNotice', { ...notice, code: 'found' }))
  })
})
