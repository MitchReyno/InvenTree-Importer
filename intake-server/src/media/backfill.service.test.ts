import type { Route } from '@invimport/test-kit/fake-pool'
import { sha256Hex, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { manualClock, MANUAL_WALL_START, useClock, useSystemClock } from '#test/support/clocks.ts'
import { decoderReply, fakePng, renditionsOf } from '#test/support/decoder-images.ts'
import {
  fakeBlobStore,
  fakeMediaBatch,
  FAKE_BATCH,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import { DECODER_IMAGE, scriptedDecoder } from '#test/support/scripted-decoder.ts'
import {
  backfillRenditions,
  backfillRuns,
  mediaWorkerStep,
  pauseAfter,
  type BackfillOptions,
} from './backfill.service.ts'
import { BlobCorruptError } from './blobs/blob-store.service.ts'
import { BACKOFF_MS, MAX_ATTEMPTS } from './rendition-backfill-policy.ts'

// The dispatcher closes after each test's own clock is gone.
useSystemClock()

const PAGE = fakePng(1000, 500)
const { preview } = photoIds(1)
const candidate = {
  id: preview,
  batch_id: FAKE_BATCH,
  width: 1000,
  height: 500,
  digest: sha256Hex(PAGE),
}
const { headers, images } = renditionsOf(1000, 500)
const RENDERED = decoderReply({ state: 'ready', renditions: headers }, ...images)

interface Page {
  /** Attempts made before this one. */
  prior?: number
  /** Whether the page still needs work once its claim holds the lock. */
  eligible?: boolean
  /** Whether the claim is still this worker's when the renditions are published. */
  owned?: boolean
  read?: () => Promise<Buffer>
  reply?: Buffer
  routes?: Route[]
}

/** One pass over a batch with one page that lacks its renditions. */
async function backfill(t: TestHooks, page: Page = {}, options: BackfillOptions = {}) {
  useClock(t, manualClock().clock)
  const { packets } = await scriptedDecoder(t, () => page.reply ?? RENDERED)
  const logs = captureLogs(t)
  const { store, sizes } = fakeBlobStore(page.read ?? (() => PAGE))
  const settled: (readonly unknown[])[] = []
  const renditions: unknown[] = []
  const db = fakeMediaBatch({
    routes: [
      ...(page.routes ?? []),
      { match: /^UPDATE public\.media_rendition_backfill a/, reply: () => [] },
      { match: 'ORDER BY p.id LIMIT $5', reply: () => [candidate] },
      { match: 'AND p.id = $5', reply: () => (page.eligible === false ? [] : [candidate]) },
      {
        match: 'SELECT count(*)::int AS count FROM public.media_rendition_backfill',
        reply: () => [{ count: page.prior ?? 0 }],
      },
      { match: 'INSERT INTO public.media_rendition_backfill', reply: () => [] },
      {
        match: 'UPDATE public.media_rendition_backfill SET outcome',
        reply: ([, , outcome, retryAfter]) => {
          settled.push([outcome, retryAfter])
          return { rows: [], rowCount: 1 }
        },
      },
      {
        match: 'SELECT 1 FROM public.media_rendition_backfill',
        reply: () => (page.owned === false ? [] : [{}]),
      },
      {
        match: 'INSERT INTO public.media_preview_rendition',
        reply: ([id, , size]) => {
          renditions.push([id, size])
          return []
        },
      },
      sizes,
      { match: /from "media_decode_command" inner join/, reply: () => [] },
    ],
  })
  const events = () => logs.records.map(({ event }) => event)
  const run = () => backfillRenditions(db.pool, store, db.binding, DECODER_IMAGE, options)
  const pass = () => mediaWorkerStep(db.pool, store, db.binding, DECODER_IMAGE, options)
  return { ...db, run, pass, events, settled, renditions, packets }
}

describe('backfill.service', () => {
  test('the worker drains prepared photos and backfill, pausing on idle or interrupted maintenance', () => {
    assert.strictEqual(pauseAfter('decoded'), false)
    assert.strictEqual(pauseAfter('interrupted'), true)
    assert.strictEqual(pauseAfter('idle'), true)
    assert.strictEqual(pauseAfter('completed'), false)
    assert.strictEqual(pauseAfter('skipped_mismatch'), false)
  })

  test('a page gets the renditions it lacks, once', async (t) => {
    const { run, renditions, settled } = await backfill(t)

    assert.strictEqual(await run(), 'completed')
    assert.deepEqual(renditions, [
      [preview, 'thumb'],
      [preview, 'card'],
    ])
    assert.deepEqual(settled, [['completed', null]])
  })

  test('a page another worker finished first is left alone', async (t) => {
    const { run, packets } = await backfill(t, { eligible: false })

    assert.isNull(await run())
    assert.lengthOf(packets, 0)
  })

  test('an outage waits longer after each attempt, and the last is not retried', async (t) => {
    const read = () => Promise.reject(new Error('disk'))

    for (const [prior, wait] of [
      [0, BACKOFF_MS[0]],
      [1, BACKOFF_MS[1]],
      [MAX_ATTEMPTS - 1, null],
    ] as const) {
      const { run, settled, events } = await backfill(t, { prior, read })
      assert.strictEqual(await run(), 'interrupted')
      assert.deepEqual(settled, [
        ['interrupted', wait === null ? null : new Date(MANUAL_WALL_START + wait)],
      ])
      assert.deepEqual(events(), ['rendition_backfill_interrupted'])
    }
  })

  test('a page whose bytes are wrong is skipped for good', async (t) => {
    const corrupt = await backfill(t, {
      read: () => Promise.reject(new BlobCorruptError('blob_corrupt')),
    })
    assert.strictEqual(await corrupt.run(), 'skipped_mismatch')
    assert.deepEqual(corrupt.events(), ['rendition_backfill_skipped'])

    const mismatched = await backfill(t, {
      reply: decoderReply({ state: 'malformed', renditions: [] }),
    })
    assert.strictEqual(await mismatched.run(), 'skipped_mismatch')
    assert.deepEqual(mismatched.settled, [['skipped_mismatch', null]])
  })

  test('a worker whose claim was taken over publishes nothing', async (t) => {
    const { run, renditions, settled } = await backfill(t, { owned: false })

    assert.strictEqual(await run(), 'interrupted')
    assert.deepEqual([renditions, settled], [[], []])
  })

  test('a busy decoder claims nothing, and a failing one is logged until it admits', async (t) => {
    const script = ['fail', 'busy', 'fail', 'admit']
    const admit = (async (_image, _kind, busy, action) => {
      const next = script.shift()
      if (next === 'fail') {
        throw new Error('decoder_reservation_refused')
      }
      return next === 'busy' ? busy : action()
    }) as NonNullable<BackfillOptions['admit']>
    const { run, events, queries } = await backfill(
      t,
      { eligible: false },
      { admit, runs: backfillRuns() },
    )

    assert.deepEqual([await run(), await run(), await run()], ['interrupted', null, 'interrupted'])
    assert.isFalse(queries.some(({ text }) => text.includes('AND p.id = $5')))
    assert.deepEqual(events(), ['rendition_backfill_admission_failed'])
    await run()
    assert.deepEqual(events(), [
      'rendition_backfill_admission_failed',
      'rendition_backfill_admission_recovered',
    ])
  })

  test('a pass that cannot read its pages does not stop the worker', async (t) => {
    let down = true
    const pages: Route = {
      match: 'ORDER BY p.id LIMIT $5',
      reply: () => {
        if (down) {
          throw new Error('database')
        }
        return []
      },
    }
    const { pass, events } = await backfill(t, { routes: [pages] }, { runs: backfillRuns() })

    assert.strictEqual(await pass(), 'interrupted')
    down = false
    assert.strictEqual(await pass(), 'idle')
    assert.deepEqual(events(), ['rendition_backfill_failed', 'rendition_backfill_resumed'])
  })
})
