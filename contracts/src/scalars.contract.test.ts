import type { TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import {
  CursorSequence,
  Digest,
  Id,
  IsoTime,
  PositivePk,
  Quantity,
  Revision,
  validInt64,
} from './scalars.ts'

const INT64_MAX = '9223372036854775807'
const PAST_INT64 = '9223372036854775808'

/** Checks the values a scalar takes, and those it refuses, each refused with a newline after it. */
function takes(schema: TSchema, valid: string[], invalid: unknown[]) {
  for (const value of valid) {
    assert.isTrue(Value.Check(schema, value), value)
    assert.isFalse(Value.Check(schema, `${value}\n`), `${value} and a newline`)
  }
  for (const value of invalid) {
    assert.isFalse(Value.Check(schema, value), String(value))
  }
}

describe('scalars', () => {
  test('an ID is a lower-case UUID of a known version and variant', () => {
    takes(
      Id,
      ['10000000-0000-4000-8000-000000000001', '01890a5d-ac96-774b-bcce-b302099a8057'],
      [
        '10000000-0000-4000-8000-00000000000A',
        '10000000-0000-0000-8000-000000000001',
        '10000000-0000-4000-7000-000000000001',
        '10000000000040008000000000000001',
        1,
      ],
    )
  })

  test('counters and keys are decimal text within an int64', () => {
    const never = ['', '01', '-1', '1.0', ' 1', PAST_INT64, '99999999999999999999', 1]
    takes(Revision, ['1', INT64_MAX], ['0', ...never])
    takes(PositivePk, ['1', INT64_MAX], ['0', ...never])
    takes(CursorSequence, ['0', '1', INT64_MAX], never)

    assert.isTrue(validInt64('0'))
    assert.isTrue(validInt64(INT64_MAX))
    for (const value of [PAST_INT64, '1\n', '+1', '']) {
      assert.isFalse(validInt64(value), value)
    }
  })

  test('a digest is 64 lower-case hexadecimal digits', () => {
    takes(Digest, ['0123456789abcdef'.repeat(4)], ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)])
  })

  test('a quantity is above nothing, to six places, and written one way', () => {
    takes(
      Quantity,
      ['1', '0.5', '0.000001', '10', `${'9'.repeat(13)}.999999`],
      ['0', '0.0', '1.0', '1.50', '0.0000001', '01', '.5', '1.', '-1', '1e3', '1'.repeat(14)],
    )
  })

  test('a time names its offset', () => {
    takes(
      IsoTime,
      ['2026-01-01T00:00:00Z', '2026-01-01T00:00:00.123456Z', '2026-01-01T00:00:00+10:30'],
      ['2026-01-01T00:00:00', '2026-01-01', '2026-01-01T00:00:00.1234567Z', '2026-01-01 00:00:00Z'],
    )
  })
})
