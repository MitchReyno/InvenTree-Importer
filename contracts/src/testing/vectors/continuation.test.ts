import { assert, describe, test } from 'vitest'
import { CONTINUATION_VECTORS, continuationFor } from './continuation.ts'

const RUNNING = { session_state: 'running', attempt_state: 'running', current: true } as const

describe('continuation', () => {
  test('each view is listed once, and gives its own row', () => {
    const views = CONTINUATION_VECTORS.map(({ view }) => JSON.stringify(view))

    assert.lengthOf(new Set(views), views.length)
    for (const { continuation, view } of CONTINUATION_VECTORS) {
      assert.deepEqual(continuationFor(view), continuation)
    }
  })

  test('a flag left out is off', () => {
    const queued = { session_state: 'queued', attempt_state: 'queued', current: true } as const

    assert.deepEqual(continuationFor(queued).needs, [])
    assert.deepEqual(continuationFor({ ...queued, paused: true }).needs, ['resume_agents'])
  })

  test('a caller’s change to a row does not reach the next caller', () => {
    continuationFor(RUNNING).needs.push('sign_in')

    assert.deepEqual(continuationFor(RUNNING).needs, [])
  })

  test('a view that is misspelt, malformed or not listed is refused', () => {
    assert.throws(() => continuationFor({ ...RUNNING, puased: true } as typeof RUNNING), '/puased')
    assert.throws(() => continuationFor({ ...RUNNING, paused: null } as never), '/paused')
    assert.throws(
      () => continuationFor({ ...RUNNING, attempt_state: 'ready' }),
      'no continuation vector for',
    )
  })
})
