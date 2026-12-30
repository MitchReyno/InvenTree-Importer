import { canonicalRecord, DecodeError } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { partCandidate } from '#test/support/match-results.ts'
import { decodeMatchResult } from './stored-result.ts'

function decode(value: unknown, digest?: Buffer) {
  const bytes = Buffer.from(canonicalRecord(value))
  return decodeMatchResult(bytes, digest ?? sha256(bytes))
}

describe('stored-result', () => {
  test('findings read back as they were settled', () => {
    const found = { verdict: 'possible', candidates: [partCandidate()] }
    assert.deepEqual<unknown>(decode(found), found)
  })

  test('findings that changed or hold no usable candidates can’t be read', () => {
    assert.throws(() => decode({ candidates: [] }, sha256('x')), DecodeError)
    for (const value of [
      null,
      {},
      { candidates: {} },
      { candidates: [], part_identities: {} },
      { candidates: [null] },
    ]) {
      assert.throws(() => decode(value), DecodeError)
    }
  })
})
