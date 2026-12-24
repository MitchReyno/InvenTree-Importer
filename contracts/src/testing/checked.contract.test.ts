import { Type } from '@sinclair/typebox'
import { assert, describe, test } from 'vitest'
import { checked, checkedArgument, checkedPart } from './checked.ts'

const HEALTH = { status: 'ok', api_version: 'bench-intake-app/1' }
const Named = Type.Object({
  name: Type.String({ maxLength: 2 }),
  tags: Type.Optional(Type.Array(Type.Any())),
})
const named = (value: unknown) => checkedPart('Named', Named, value)

describe('checked', () => {
  test('a contract’s value comes back as it is; a wrong one names each field', () => {
    assert.strictEqual(checked('Health', HEALTH), HEALTH)
    assert.throws(
      () => checked('Health', { status: 'down' }),
      /^Health refuses the built value: .*\/status \(/,
    )
  })

  test('a part is checked the same way, with text counted in characters', () => {
    const value = { name: '😀😀' }

    assert.strictEqual(named(value), value)
    assert.throws(() => named({ name: 'abc' }), 'Named refuses the built value: /name')
    assert.throws(() => named({}), /^Named refuses the built value: /)
    assert.throws(() => named(new Map()), 'Named refuses the built value: / is not an object')
    assert.deepEqual(checkedPart('Names', Type.Array(Type.String()), ['a']), ['a'])
  })

  test('what JSON cannot carry is named by its path, however deep', () => {
    const cycle: unknown[] = []
    cycle.push(cycle)
    const shared = { a: 1 }

    named({ name: 'a', tags: [shared, shared, null, Object.create(null)] })
    for (const [tag, path] of [
      [new Map(), '/tags/0'],
      [new Date(0), '/tags/0'],
      [{ at: undefined }, '/tags/0/at'],
      [{ at: () => 1 }, '/tags/0/at'],
      [cycle, '/tags/0/0'],
    ] as const) {
      assert.throws(
        () => named({ name: 'a', tags: [tag] }),
        `Named refuses the built value: ${path} is not JSON data`,
      )
    }
    assert.throws(() => checked('Health', new Map()), '/ is not JSON data')
  })

  test('an argument is a plain object with nothing left undefined', () => {
    const value = { a: null }

    assert.strictEqual(checkedArgument('Options', value), value)
    for (const wrong of [null, undefined, [], 'text', new Map()]) {
      assert.throws(
        () => checkedArgument('Options', wrong),
        'Options refuses the built value: / is not an object',
      )
    }
    assert.throws(
      () => checkedArgument('Options', { a: undefined }),
      'Options refuses the built value: /a is not JSON data',
    )
  })
})
