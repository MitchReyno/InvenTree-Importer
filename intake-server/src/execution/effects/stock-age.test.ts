import { assert, describe, test } from 'vitest'
import { createdBefore, dayBefore, provenOlder } from './stock-age.ts'

const SENT = new Date('2026-09-02T12:00:00Z')

describe('stock-age', () => {
  test('a time is proof only past every zone, the minute it names and the clocks’ drift', () => {
    // 12:00 less 5 minutes of drift, 12 hours of zone and the minute itself.
    assert.isTrue(createdBefore('2026-09-01 23:53', SENT))
    assert.isFalse(createdBefore('2026-09-01 23:54', SENT))
    assert.isFalse(createdBefore('2026-09-02 11:00', SENT))
  })

  for (const created of [
    null,
    undefined,
    '',
    '2026-09-01',
    '2026-09-01T23:00:00Z',
    '2026-13-45 99:99',
    7,
  ]) {
    test(`a time that can’t be read (${created}) proves nothing`, () => {
      assert.isFalse(createdBefore(created, SENT))
    })
  }

  test('the day to list stock from leaves out nothing the send can have made, in any zone', () => {
    const drift = 5 * 60_000
    for (const sent of [
      '2026-09-02T00:00:00.000Z',
      '2026-09-02T12:00:00Z',
      '2026-09-02T23:59:59.999Z',
    ]) {
      const day = dayBefore(new Date(sent))
      assert.strictEqual(day, '2026-09-01')
      // The furthest west zone's midnight is the latest one of that day.
      assert.isBelow(Date.parse(`${day}T00:00:00-12:00`), Date.parse(sent) - drift)
    }
  })

  test('an item read before the send is older, whatever its time says', () => {
    const held = new Set(['9'])

    assert.isTrue(provenOlder({ pk: '9', created: null }, SENT, held))
    assert.isFalse(provenOlder({ pk: '10', created: null }, SENT, held))
    assert.isTrue(provenOlder({ pk: '10', created: '2026-01-01 00:00' }, SENT, held))
  })
})
