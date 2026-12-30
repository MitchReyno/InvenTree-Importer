import { DecodeError } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { decodeStored, sha256, verifyBytes } from './digest.ts'

// The FIPS 180-2 vector for "abc".
const ABC = Buffer.from('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'hex')

describe('digest', () => {
  test('text and bytes hash to the published vector', () => {
    assert.isTrue(sha256('abc').equals(ABC))
    assert.isTrue(sha256(new Uint8Array([97, 98, 99])).equals(ABC))
  })

  test('bytes pass only against their own whole digest', () => {
    const flipped = Buffer.from(ABC)
    flipped[31]! ^= 1

    assert.doesNotThrow(() => verifyBytes(Buffer.from('abc'), ABC))
    assert.throws(() => verifyBytes(Buffer.from('abd'), ABC), 'retained_bytes_corrupt')
    assert.throws(() => verifyBytes(Buffer.from('abc'), flipped), 'retained_bytes_corrupt')
    for (const wrongLength of [ABC.subarray(0, 31), Buffer.concat([ABC, ABC]), Buffer.alloc(0)]) {
      assert.throws(() => verifyBytes(Buffer.from('abc'), wrongLength), 'retained_bytes_corrupt')
    }
  })

  test('whatever a decoder throws says the stored bytes can’t be read, in its own words', () => {
    assert.strictEqual(
      decodeStored(() => 1),
      1,
    )
    const known = new DecodeError('retained_bytes_corrupt')
    for (const error of [new Error('invalid_stock_plan'), new TypeError('not iterable'), known]) {
      const decode = () => {
        throw error
      }
      assert.throws(() => decodeStored(decode), DecodeError, error.message)
    }
  })
})
