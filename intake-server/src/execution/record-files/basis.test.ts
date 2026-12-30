import { DecodeError } from '@invimport/contracts/json'
import { assert, describe, expect, test } from 'vitest'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { recordBasis } from '#test/support/record-files.ts'
import { decodeRecordBasis, encodeRecordBasis, MAX_RECORD_BASIS_BYTES } from './basis.ts'

describe('basis', () => {
  test('a basis is read only as the plan’s digest and this version name it', () => {
    const basis = recordBasis(newRecordsPlan({ version: 5, makes: 'stock' }).plan)
    const { bytes, digest } = encodeRecordBasis(basis)

    assert.deepEqual(decodeRecordBasis(bytes, digest.toString('hex')), basis)
    expect(() => decodeRecordBasis(bytes, 'f'.repeat(64))).toThrow()
    const other = encodeRecordBasis({ ...basis, version: 'other' as never })
    expect(() => decodeRecordBasis(other.bytes, other.digest.toString('hex'))).toThrow(
      'record_basis_version_unknown',
    )
    const none = encodeRecordBasis(null as never)
    expect(() => decodeRecordBasis(none.bytes, none.digest.toString('hex'))).toThrow(DecodeError)
  })

  test('a basis as large as its table keeps is read back', () => {
    const { plan } = newRecordsPlan({ version: 5, makes: 'stock' })
    const empty = encodeRecordBasis(recordBasis(plan, { names: { 'part:1': '' } })).bytes.length
    const names = { 'part:1': 'n'.repeat(MAX_RECORD_BASIS_BYTES - empty) }
    const { bytes, digest } = encodeRecordBasis(recordBasis(plan, { names }))

    assert.lengthOf(bytes, MAX_RECORD_BASIS_BYTES)
    assert.deepEqual(decodeRecordBasis(bytes, digest.toString('hex')).names, names)
  })
})
