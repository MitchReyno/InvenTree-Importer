import type { Route } from '@invimport/test-kit/fake-pool'
import type { TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { fakeMediaBatch } from '#test/support/fake-media-batch.ts'
import { DECODER_IMAGE, scriptedDecoder } from '#test/support/scripted-decoder.ts'
import type { BlobStore } from './blobs/blob-store.service.ts'
import { drainMedia } from './drain.ts'

// The dispatcher closes after each test's own clock is gone.
useSystemClock()

const settle = () => new Promise((resolve) => setImmediate(resolve))

/** Lanes over a batch with nothing to do, but for what `routes` say. */
async function drain(t: TestHooks, slots: 1 | 2, routes: Route[] = []) {
  const time = manualClock()
  useClock(t, time.clock)
  await scriptedDecoder(t, (packet) => packet, slots)
  const db = fakeMediaBatch({
    routes: [
      ...routes,
      { match: /from "media_decode_command" inner join/, reply: () => [] },
      { match: 'public.media_rendition_backfill', reply: () => [] },
      { match: 'processing_figure_', reply: () => [] },
    ],
  })
  const stop = new AbortController()
  onTestFinished(() => stop.abort())
  const running = drainMedia(
    db.pool,
    {} as BlobStore,
    db.binding,
    DECODER_IMAGE,
    slots,
    stop.signal,
  )
  running.catch(() => undefined)
  const asked = (text: string | RegExp) =>
    db.queries.filter((query) => query.text.match(text)).length
  /** Waits until `count` lanes rest. */
  const resting = async (count: number) => {
    for (
      let turn = 0;
      time.pendingTimers().filter(({ at }) => at === time.clock.now() + 500).length < count;
      turn += 1
    ) {
      assert.isBelow(turn, 5_000, 'the lanes did not come to rest')
      await settle()
    }
  }
  return { time, stop, running, asked, resting }
}
const DECODES = /from "media_decode_command" inner join/

describe('drain', () => {
  test('one lane decodes, backfills and renders, and looks again after its rest', async (t) => {
    const { time, stop, running, asked, resting } = await drain(t, 1)
    await resting(1)

    assert.strictEqual(asked(DECODES), 1)
    assert.strictEqual(asked(/SKIP LOCKED/), 1)
    time.advance(500)
    await resting(1)
    assert.strictEqual(asked(DECODES), 2)
    // The sweep waits for its own, longer interval.
    assert.strictEqual(asked(/^DELETE FROM public\.processing_figure_render/), 1)
    stop.abort()
    await running
  })

  test('a second lane only decodes', async (t) => {
    const { stop, running, asked, resting } = await drain(t, 2)
    await resting(2)

    assert.strictEqual(asked(DECODES), 2)
    assert.strictEqual(asked(/SKIP LOCKED/), 1)
    stop.abort()
    await running
  })

  test('a lane that fails stops the other, and its error is reported', async (t) => {
    const failure = new Error('database')
    const { running } = await drain(t, 2, [
      {
        match: /^DELETE FROM public\.processing_figure_render/,
        reply: () => {
          throw failure
        },
      },
    ])

    await expect(running).rejects.toBe(failure)
  })
})
