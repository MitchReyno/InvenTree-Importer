import { Type, type TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import {
  calendarDate,
  captureTags,
  inheritable,
  tagKey,
  label,
  object,
  repeatedTag,
  selection,
} from './capture-primitives.ts'

const accepts = (schema: TSchema, ...values: unknown[]) =>
  values.map((value) => Value.Check(schema, value))

describe('capture-primitives', () => {
  test('an object takes nothing it does not name', () => {
    const named = object({ name: label })

    assert.deepEqual(accepts(named, { name: 'Reel' }, { name: 'Reel', extra: 1 }, {}), [
      true,
      false,
      false,
    ])
  })

  test('a selection carries a value only when it is set', () => {
    const quantity = selection(Type.Integer())

    assert.deepEqual(accepts(quantity, { mode: 'unset' }, { mode: 'unknown' }, { mode: 'clear' }), [
      true,
      true,
      true,
    ])
    assert.deepEqual(
      accepts(quantity, { mode: 'set', value: 1 }, { mode: 'set' }, { mode: 'clear', value: 1 }),
      [true, false, false],
    )
    assert.deepEqual(accepts(quantity, { mode: 'set', value: 'one' }), [false])
  })

  test('only an inheritable one may inherit', () => {
    assert.deepEqual(accepts(selection(Type.Integer()), { mode: 'inherit' }), [false])
    assert.deepEqual(
      accepts(inheritable(Type.Integer()), { mode: 'inherit' }, { mode: 'set', value: 1 }),
      [true, true],
    )
  })

  test('a calendar date is a year, month and day with no time', () => {
    assert.deepEqual(accepts(calendarDate, '2026-01-31', '0001-01-01'), [true, true])
    assert.deepEqual(accepts(calendarDate, '0000-01-01', '2026-1-31', '2026-01-31\n'), [
      false,
      false,
      false,
    ])
  })

  test('tags are distinct, hold something and number 32 at most', () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => `tag ${index}`)

    assert.deepEqual(accepts(captureTags, [], ['new', 'New'], many(32)), [true, true, true])
    assert.deepEqual(accepts(captureTags, ['new', 'new'], [' '], [''], many(33)), [
      false,
      false,
      false,
      false,
    ])
  })

  test('InvenTree takes a tag as one in any case, comparing in upper case', () => {
    assert.strictEqual(tagKey('ÉLAN'), tagKey('élan'))
    assert.strictEqual(tagKey('10\u00b5F'), tagKey('10\u03bcF'))
    assert.strictEqual(tagKey('\u1f80'), tagKey('\u1f88'))
    assert.notStrictEqual(tagKey('reel'), tagKey('reels'))
    // Each pair is one only in lower case, or where a letter becomes two.
    for (const [one, other] of [
      ['10\u2126', '10\u03a9'],
      ['\u212a', 'K'],
      ['stra\u00dfe', 'STRASSE'],
    ] as const) {
      assert.notStrictEqual(tagKey(one), tagKey(other), one)
    }
    assert.isUndefined(repeatedTag([]))
    assert.isUndefined(repeatedTag(['Reel', 'SMD']))
    assert.strictEqual(repeatedTag(['Reel', 'SMD', 'smd', 'REEL']), 2)
  })
})
