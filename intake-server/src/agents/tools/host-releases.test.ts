import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import type { SessionToolOutput } from './session-tool-context.ts'
import { assert, test, describe } from 'vitest'
import { setImmediate as turn } from 'node:timers/promises'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { hostReleases } from './host-releases.ts'
import { RELEASE_HOLD_MS } from './release-hold.ts'

describe('host-releases', () => {
  /** Releases that settle only when told, by view. */
  function steered() {
    const settle = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
    const releases = hostReleases(
      (_attempt, view) =>
        new Promise<void>((resolve, reject) => {
          settle.set(view, { resolve, reject })
        }),
    )
    const holding = (attempt: string) => {
      const state = { over: false }
      void releases.hold(attempt).then(() => {
        state.over = true
      })
      return state
    }
    return { releases, settle, holding }
  }

  test('a hold waits for every release under way when it is checked, and for no later one', async (t) => {
    useClock(t, manualClock().clock)
    const { releases, settle, holding } = steered()
    releases.release('a', '1')
    releases.release('a', '2')
    const hold = holding('a')
    releases.release('a', '3')
    settle.get('1')!.resolve()
    await turn()
    assert.strictEqual(hold.over, false)
    // A release that failed is settled too: only the database says whether it took effect.
    settle.get('2')!.reject(new Error('connection_lost'))
    await turn()
    assert.strictEqual(hold.over, true)
    const next = holding('a')
    await turn()
    assert.strictEqual(next.over, false)
  })

  test('several slow releases share one bound', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { releases, holding } = steered()
    releases.release('a', '1')
    releases.release('a', '2')
    const hold = holding('a')
    manual.advance(RELEASE_HOLD_MS - 1)
    await turn()
    assert.strictEqual(hold.over, false)
    manual.advance(1)
    await turn()
    assert.strictEqual(hold.over, true)
  })

  test('an attempt with nothing under way is not held, whatever another attempt waits for', async (t) => {
    useClock(t, manualClock().clock)
    const { releases, settle, holding } = steered()
    releases.release('a', '1')
    const other = holding('b')
    await turn()
    assert.strictEqual(other.over, true)
    settle.get('1')!.resolve()
    await turn()
    const done = holding('a')
    await turn()
    assert.strictEqual(done.over, true)
  })

  describe('a followed response', () => {
    const photo = (view: string) =>
      ({
        result: { ok: true, view_seq: view, pending_inbox: 0 },
        images: [{}],
      }) as SessionToolOutput

    function followed() {
      const recorded: string[] = []
      const releases = hostReleases(async (attempt, view) => {
        recorded.push(`${attempt}:${view}`)
      })
      const response = new EventEmitter() as ServerResponse
      return { recorded, response, replies: releases.follow('a', response) }
    }

    test('releases each fetched photo once the whole response has gone', () => {
      const { recorded, response, replies } = followed()
      replies.answered(1, 'fetch_evidence', photo('7'))
      replies.answered(2, 'fetch_evidence', photo('8'))
      assert.deepEqual(recorded, [])
      response.emit('finish')
      assert.deepEqual(recorded, ['a:7', 'a:8'])
    })

    test('releases nothing when the client went first', () => {
      const { recorded, response, replies } = followed()
      replies.answered(1, 'fetch_evidence', photo('7'))
      response.emit('close')
      assert.deepEqual(recorded, [])
    })

    test('releases no view but a fetched photo’s, and only the last reply to one request', () => {
      const { recorded, response, replies } = followed()
      const refused = { result: { ok: false, view_seq: '1' }, images: [{}] }
      replies.answered(1, 'fetch_evidence', refused as unknown as SessionToolOutput)
      replies.answered(2, 'fetch_evidence', { ...photo('2'), images: [] })
      replies.answered(3, 'preview_images', photo('3'))
      replies.answered(4, 'fetch_evidence', photo('4'))
      replies.answered(4, 'fetch_evidence', photo('5'))
      response.emit('finish')
      assert.deepEqual(recorded, ['a:5'])
    })
  })
})
