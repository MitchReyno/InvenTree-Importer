import { sha256Hex, type TestHooks } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { ViewInput } from '@invimport/media-decoder/protocol'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { decoderReply, fakePng } from '#test/support/decoder-images.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import { DECODER_IMAGE, renderedView, scriptedDecoder } from '#test/support/scripted-decoder.ts'
import {
  isolatedViewRenderer,
  RENDER_POLL_MS,
  RENDER_SWEEP_INTERVAL_MS,
  runFigureRenderConsumer,
} from './figure-render-consumer.ts'

useSystemClock()

const settle = () => new Promise((resolve) => setImmediate(resolve))
const until = async (met: () => boolean) => {
  for (let turn = 0; !met(); turn += 1) {
    assert.isBelow(turn, 1_000, 'the consumer did not get there')
    await settle()
  }
}

/** A consumer of an empty queue on a manual clock, stopped when the test ends. */
function consumer(t: TestHooks, { listens = true } = {}) {
  const time = manualClock()
  useClock(t, time.clock)
  const { pool, clients, queries, releases } = fakePool([
    {
      match: /^LISTEN /,
      reply: () => {
        if (!listens) {
          throw new Error('listen_refused')
        }
        return []
      },
    },
    { match: /^(UNLISTEN|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|SET )/, reply: () => [] },
    // An empty queue: nothing to claim, delete, return to the queue or collect.
    { match: 'processing_figure_', reply: () => [] },
  ])
  const stop = new AbortController()
  onTestFinished(() => stop.abort())
  const outcomes: string[] = []
  const running = runFigureRenderConsumer({
    pool,
    store: {} as BlobStore,
    binding: FAKE_BINDING,
    render: async () => ({ state: 'malformed' }),
    signal: stop.signal,
    onOutcome: (outcome) => outcomes.push(outcome),
  })
  // Each test awaits this itself; a rejection before then is not unhandled.
  running.catch(() => undefined)
  /** Waits until the consumer has looked `count` times and is waiting again. */
  const looked = (count: number) =>
    until(() => outcomes.length === count && time.pendingTimers().length > 0)
  const swept = () => queries.filter(({ text }) => text.startsWith('DELETE FROM public.')).length
  return { time, listener: () => clients[0]!, releases, stop, running, outcomes, looked, swept }
}

describe('figure-render-consumer', () => {
  test('it looks again when notified, or when the poll comes round', async (t) => {
    const { time, listener, outcomes, looked, stop, running } = consumer(t)
    await looked(1)

    listener().emit('notification')
    await looked(2)
    time.advance(RENDER_POLL_MS - 1)
    await settle()
    assert.lengthOf(outcomes, 2)
    time.advance(1)
    await looked(3)
    stop.abort()
    await running
  })

  test('it sweeps at the start, and again only once the interval has passed', async (t) => {
    const { time, listener, looked, swept } = consumer(t)
    await looked(1)
    assert.strictEqual(swept(), 1)

    listener().emit('notification')
    await looked(2)
    assert.strictEqual(swept(), 1)
    time.advance(RENDER_SWEEP_INTERVAL_MS)
    await looked(3)
    assert.strictEqual(swept(), 2)
  })

  test('stopping it ends its subscription and gives the connection back', async (t) => {
    const { looked, stop, running, releases } = consumer(t)
    await looked(1)

    stop.abort()
    await running

    assert.deepEqual(releases.at(-1), { client: 0, discarded: undefined })
  })

  test('a lost listening connection stops it, and is discarded', async (t) => {
    const { listener, looked, running, releases } = consumer(t)
    await looked(1)
    const lost = new Error('connection lost')

    listener().emit('error', lost)

    await expect(running).rejects.toBe(lost)
    assert.deepEqual(releases.at(-1), { client: 0, discarded: true })
  })

  test('a connection that cannot listen is discarded', async (t) => {
    const { running, releases } = consumer(t, { listens: false })

    await expect(running).rejects.toThrow('listen_refused')
    assert.deepEqual(releases, [{ client: 0, discarded: true }])
  })

  test('a view the decoder renders comes back as its pictures, and a malformed one as that', async (t) => {
    const bytes = fakePng(100, 100)
    const page = { digest: sha256Hex(bytes), bytes, width: 100, height: 100 }
    const recipe = croppedFrom(originalVersion(1), 2).recipe as ViewInput['recipe']
    let malformed = false
    await scriptedDecoder(t, (packet) =>
      malformed ? decoderReply({ state: 'malformed' }) : renderedView(packet),
    )
    const render = isolatedViewRenderer(DECODER_IMAGE)

    const ready = await render({ ...page, recipe, marks: null })
    malformed = true

    assert.hasAllKeys(ready, ['state', 'view', 'thumb', 'preview'])
    assert.deepEqual(await render({ ...page, recipe, marks: null }), { state: 'malformed' })
  })
})
