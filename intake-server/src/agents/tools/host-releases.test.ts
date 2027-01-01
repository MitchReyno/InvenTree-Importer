import { randomUUID } from 'node:crypto'
import { validate } from '@invimport/contracts'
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
    const SENT = [{ mediaType: 'image/jpeg', base64: 'AAAA' }]
    const DESCRIBED = {
      width: 1,
      height: 1,
      media_type: 'image/jpeg' as const,
      sha256: 'a'.repeat(64),
      scale: 1,
    }

    const SOURCE = {
      kind: 'media_version' as const,
      evidence_id: randomUUID(),
      version_id: randomUUID(),
      sha256: 'b'.repeat(64),
    }
    // What `fetch_evidence` always describes, image or not (`image-delivery.service.ts`).
    const FETCHED = {
      ok: true as const,
      pending_inbox: 0,
      id: SOURCE.version_id,
      evidence_label: 'Photo 1',
      pages: [{ page: 1, width: 1, height: 1 }],
    }

    /** A photo as `fetchEvidenceImage` answers a stage session (`image-delivery.service.ts`). */
    const photo = (view_seq: string): SessionToolOutput => ({
      result: {
        ...FETCHED,
        view_seq,
        source: SOURCE,
        delivered: { page: 1, ...DESCRIBED },
      },
      images: SENT,
    })

    function followed() {
      const recorded: string[] = []
      const releases = hostReleases(async (attempt, view) => {
        recorded.push(`${attempt}:${view}`)
      })
      const response = new EventEmitter() as ServerResponse
      const follower = releases.follow('a', response)
      const replies = {
        answered(id: number, tool: string, output: SessionToolOutput) {
          validate('SessionToolResult', output.result)
          follower.answered(id, tool, output)
        },
      }
      return { recorded, response, replies }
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

    test('releases nothing for a reply that carries no photo view', () => {
      const { recorded, response, replies } = followed()
      // An exhausted image budget sends the metadata alone (`image-delivery.service.ts`).
      replies.answered(1, 'fetch_evidence', { result: FETCHED })
      replies.answered(2, 'fetch_evidence', {
        result: {
          ok: false,
          error: 'outcome_uncertain',
          message: 'The image was withheld.',
          pending_inbox: 0,
        },
      })
      // A preview is not a photo view (`image-stage-tools.service.ts`).
      replies.answered(3, 'preview_images', {
        result: {
          ok: true,
          pending_inbox: 0,
          crops: [
            {
              state: 'rendered',
              label: 'marking',
              width: 1,
              height: 1,
              flags: [],
              white_balance_gains: null,
            },
          ],
          images: [DESCRIBED],
        },
        images: SENT,
      })
      replies.answered(4, 'fetch_evidence', photo('4'))
      response.emit('finish')
      assert.deepEqual(recorded, ['a:4'])
    })
  })
})
