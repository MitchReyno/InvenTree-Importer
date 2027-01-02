import { assert, describe, test } from 'vitest'
import { namedDelivery } from './handover.service.ts'

describe('handover.service', () => {
  const FIRST = 'first'
  const SECOND = 'second'
  const THIRD = 'third'

  type Item = Parameters<typeof namedDelivery>[0]

  const item = (facts: Partial<Item> = {}): Item => ({
    expected_attempt_id: FIRST,
    acked_by: null,
    given: false,
    moves: [],
    ...facts,
  })
  const readBy = (reader: string | null, waiting: string | null = null) => ({ reader, waiting })
  const move = (from: string, to: string | null, generation: string | null = null) => ({
    from,
    to,
    generation,
  })

  test('a message waits, unread, while its session reads the lot', () => {
    assert.deepEqual(namedDelivery(item(), readBy(FIRST), FIRST), { read: false })
    assert.deepEqual(namedDelivery(item({ given: true }), readBy(FIRST), null), {
      read: false,
      delivered: true,
    })
  })

  test('only its own session’s acknowledgement reads it', () => {
    const given = { given: true }
    assert.deepEqual(namedDelivery(item({ ...given, acked_by: FIRST }), readBy(SECOND), FIRST), {
      read: true,
    })
    assert.deepEqual(namedDelivery(item({ ...given, acked_by: SECOND }), readBy(SECOND), FIRST), {
      read: false,
      undelivered: 'unconfirmed',
    })
    assert.deepEqual(namedDelivery(item({ acked_by: SECOND }), readBy(SECOND), FIRST), {
      read: false,
      undelivered: 'not_delivered',
    })
  })

  test('each session in a chain of moves shows where the message came from and went', () => {
    const moved = item({
      moves: [move(SECOND, THIRD), move(FIRST, SECOND)],
      given: true,
      acked_by: THIRD,
    })
    const lot = readBy(THIRD)
    assert.deepEqual(namedDelivery(moved, lot, FIRST), { read: false, moved_to: SECOND })
    assert.deepEqual(namedDelivery(moved, lot, SECOND), {
      read: false,
      moved_from: FIRST,
      moved_to: THIRD,
    })
    const last = { read: true, moved_from: SECOND }
    assert.deepEqual(namedDelivery(moved, lot, THIRD), last)
    // The lot's whole history shows it once, where it is now.
    assert.deepEqual(namedDelivery(moved, lot, null), last)
  })

  test('a move with no replacement yet waits only while its queue entry does', () => {
    const moved = item({ moves: [move(FIRST, null, '4')] })
    assert.deepEqual(namedDelivery(moved, readBy(null, '4'), FIRST), {
      read: false,
      moved_to: null,
    })
    for (const lot of [readBy(null, '5'), readBy(null), readBy(SECOND), undefined]) {
      assert.deepEqual(namedDelivery(moved, lot, FIRST), {
        read: false,
        undelivered: 'not_delivered',
      })
    }
  })
})
