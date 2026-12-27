import { assert, describe, expect, test } from 'vitest'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { recordBasis } from '#test/support/record-files.ts'
import { decodeRecordBasis, encodeRecordBasis } from './basis.ts'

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
  })
})
