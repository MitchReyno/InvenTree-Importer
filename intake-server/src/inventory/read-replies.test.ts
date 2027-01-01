import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  blankAsNull,
  flag,
  jsonBody,
  optionalPk,
  pk,
  requiredText,
  requirePk,
  text,
  unavailable,
  Unavailable,
} from './read-replies.ts'

useSystemClock()

const MOST = 64
const read = (body: BodyInit | null, init: ResponseInit = {}) =>
  jsonBody(
    new Response(body, { headers: { 'content-type': 'application/json' }, ...init }),
    MOST,
    1000,
  )

describe('read-replies', () => {
  test('a value of another type or size than InvenTree gives is malformed', () => {
    const refused: (() => unknown)[] = [
      () => pk('7'),
      () => pk(0),
      () => pk(1.5),
      () => pk(2 ** 53),
      () => text(7),
      () => text('a\u0000'),
      () => text('\ud800'),
      () => text('é'.repeat(2049)),
      () => requiredText(''),
      () => flag('true'),
      () => flag(undefined),
    ]
    for (const value of refused) {
      assert.throws(value, Unavailable, 'match_read_malformed')
    }
    assert.strictEqual(pk(7), '7')
    assert.lengthOf(text('é'.repeat(2048)), 2048)
  })

  test('nothing is told from an empty value, and an absent one stays absent', () => {
    assert.deepEqual([blankAsNull(''), blankAsNull(null), blankAsNull('B1')], [null, null, 'B1'])
    assert.deepEqual(optionalPk({}, 'category'), {})
    assert.deepEqual(optionalPk({ category: null }, 'category'), { category: null })
  })

  test('only a whole JSON answer of status 200 is read', async () => {
    assert.deepEqual(await read('{"pk":7}'), { pk: 7 })
    const wrong = [
      [read('{}', { status: 404 }), 'status'],
      [read(null, { status: 302 }), 'redirect'],
      [read('{}', { headers: { 'content-type': 'text/html' } }), 'malformed'],
      [read('{"pk":'), 'malformed'],
      [read('{"pk":7,"pk":8}'), 'malformed'],
      [read(`"${'a'.repeat(MOST)}"`), 'over_bound'],
    ] as const
    for (const [answer, reason] of wrong) {
      await expect(answer).rejects.toMatchObject({ reason })
    }
  })

  test('a failed read says why, or that it never came back', () => {
    assert.strictEqual(unavailable(new Unavailable('over_bound')).reason, 'over_bound')
    assert.strictEqual(unavailable(new Error('socket')).reason, 'transport')
  })

  test('only an ID InvenTree could have is asked for', () => {
    requirePk('9223372036854775807')
    for (const wrong of ['0', '07', '-1', '7/', '9223372036854775808']) {
      assert.throws(() => requirePk(wrong), 'read_operation_refused')
    }
  })
})
