import { assert, describe, test } from 'vitest'
import { LIVE_TOPICS } from '@invimport/contracts'
import { isEventKind, windowTopics } from './topics.ts'

describe('topics', () => {
  test('a window names each touched topic once, in the contract order', () => {
    const kinds = ['session_changed', 'media_changed', 'capture_changed', 'media_removed']
    const topics = windowTopics(kinds)!

    assert.sameMembers(topics, ['capture', 'media', 'sessions'])
    assert.deepEqual(
      topics,
      LIVE_TOPICS.filter((topic) => topics.includes(topic)),
    )
  })

  test('one unknown kind makes the whole window a reset, and an empty one touches nothing', () => {
    assert.isNull(windowTopics(['capture_changed', 'something_new']))
    assert.deepEqual(windowTopics([]), [])
  })

  test('a name every object inherits is not a kind', () => {
    assert.isTrue(isEventKind('session_status'))
    for (const kind of ['toString', 'constructor', '__proto__', '']) {
      assert.isFalse(isEventKind(kind), kind)
      assert.isNull(windowTopics([kind]), kind)
    }
  })
})
