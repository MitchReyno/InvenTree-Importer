import type { Route } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { sha256Hex, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { canonicalMedia } from '#/media/canonical.ts'
import { DecoderDispatcherBusyError } from '#/media/dispatcher-client.ts'
import { manualClock, MANUAL_WALL_START, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  fakeBlobStore,
  fakeMediaBatch,
  FAKE_BATCH,
  PAGE,
  photoDigest,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import type { ClaimableRender } from './figure-renders.repository.ts'
import {
  collectReleasedBlob,
  enqueueFigureRenders,
  MAX_RENDER_ATTEMPTS,
  previewRenders,
  renderFigureStep,
  sweepFigureRenders,
  type RenderedView,
  type RenderRecipe,
  type ViewRenderInput,
} from './figure-renders.service.ts'

useSystemClock()

const RENDER = testId('8', 1)
const RETRY_AT = new Date(MANUAL_WALL_START + 5_000)

const recipe = {
  version: 'bench-intake-view/1',
  source_version_id: photoIds(1).original,
  source_digest: photoDigest(1),
  page: 1,
  page_width: PAGE.width,
  page_height: PAGE.height,
  view: {
    region: { x: 0, y: 0, width: 100, height: 100 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
  },
} as Extract<RenderRecipe, { version: 'bench-intake-view/1' }>
const bytesOf = (value: unknown) => Buffer.from(canonicalMedia(value))

const claimable = (values: Partial<ClaimableRender> = {}): ClaimableRender => ({
  id: RENDER,
  batch_id: FAKE_BATCH,
  purpose: 'view',
  recipe_bytes: bytesOf(recipe),
  recipe_digest: sha256(bytesOf(recipe)),
  marks_bytes: null,
  marks_digest: null,
  attempts: 0,
  ...values,
})

const image = (name: string) => ({ bytes: Buffer.from(name), width: 100, height: 100 })
const READY: RenderedView = {
  state: 'ready',
  view: image('view'),
  thumb: image('thumb'),
  preview: null,
}
const digestOf = (name: string) => sha256Hex(Buffer.from(name))

interface Queue {
  /** The queued renders, in claim order. */
  renders?: readonly ClaimableRender[]
  /** Batches whose media revision another transaction holds. */
  busy?: readonly string[]
  /** Renders whose photo is found removed once its batch is locked. */
  removed?: readonly string[]
  /** Whether the claim is still this consumer's when it settles. */
  owned?: boolean
  page?: { width: number; height: number } | null
}

/** The render queue of one batch, whose claims skip what `figure-renders.repository.ts` skips. */
function queue({
  renders = [claimable()],
  busy = [],
  removed = [],
  owned = true,
  page = PAGE,
}: Queue) {
  const blobs = fakeBlobStore()
  const updates: { text: string; values: readonly unknown[] }[] = []
  const locked = (batchId: unknown) => !busy.includes(batchId as string)
  const routes: Route[] = [
    {
      match: 'FOR UPDATE OF r SKIP LOCKED',
      reply: (values) => {
        const [batches, skipped] = values.slice(4) as string[][]
        const next = renders.find(
          (render) => !batches!.includes(render.batch_id) && !skipped!.includes(render.id),
        )
        return next ? [next] : []
      },
    },
    { match: 'pg_try_advisory_xact_lock', reply: ([id]) => [{ locked: locked(id) }] },
    {
      match: 'WHERE r.id=$1',
      reply: ([id]) => [{ removed: removed.includes(id as string) }],
    },
    {
      match: /^UPDATE public\.processing_figure_render/,
      reply: (values, text) => {
        updates.push({ text, values })
        return { rows: [], rowCount: 1 }
      },
    },
    {
      match: /WHERE id=\$1 AND lease_owner=\$2 AND state='queued' FOR UPDATE/,
      reply: () => (owned ? [{}] : []),
    },
    {
      match: "SELECT encode(blob_digest,'hex') AS digest, width, height",
      reply: () => (page ? [{ digest: photoDigest(1), ...page }] : []),
    },
    blobs.sizes,
  ]
  const db = fakeMediaBatch({ routes })
  return { ...db, store: blobs.store, updates, published: () => blobs.published.map(String) }
}

/** One step over the queue, rendering with `render`, and what it wrote. */
async function step(
  t: TestHooks,
  state: Queue,
  render: (input: ViewRenderInput) => Promise<RenderedView> = async () => READY,
) {
  useClock(t, manualClock().clock)
  const db = queue(state)
  const asked: ViewRenderInput[] = []
  const outcome = await renderFigureStep(db.pool, db.store, db.binding, (input) => {
    asked.push(input)
    return render(input)
  })
  return { ...db, outcome, asked, last: db.updates.at(-1) }
}
const failing = (error: Error) => () => Promise.reject(error)

describe('figure-renders.service', () => {
  describe('asking for a render', () => {
    /** What each insert returns, and the request already stored, if any. */
    const store = (inserted: string | null, existing: string | null) => {
      const reply = (id: string | null) => () => (id ? [{ id }] : [])
      return fakeMediaBatch({
        routes: [
          { match: 'INSERT INTO public.processing_figure_render', reply: reply(inserted) },
          { match: 'SELECT id FROM public.processing_figure_render', reply: reply(existing) },
          { match: 'pg_notify', reply: () => [] },
        ],
      })
    }

    test('a new view is stored and its consumer woken', async () => {
      const { client, queries } = store(RENDER, null)

      assert.deepEqual(await enqueueFigureRenders(client, FAKE_BATCH, [{ recipe }]), [RENDER])
      assert.deepEqual(queries.at(-1)?.values, ['processing_figure_render', FAKE_BATCH])
    })

    test('a view already asked for is shared, and one swept meanwhile is tried again', async () => {
      const shared = store(null, RENDER)
      const swept = store(null, null)

      assert.deepEqual(await enqueueFigureRenders(shared.client, FAKE_BATCH, [{ recipe }]), [
        RENDER,
      ])
      await expect(enqueueFigureRenders(swept.client, FAKE_BATCH, [{ recipe }])).rejects.toThrow(
        'figure_render_enqueue_conflict',
      )
      assert.lengthOf(
        swept.queries.filter(({ text }) => text.startsWith('INSERT')),
        3,
      )
    })

    test('a preview’s state is given in the order asked, and a swept one is gone', async () => {
      const row = { id: RENDER, state: 'ready' as const, digest: 'd', width: 1, height: 1 }
      const { client } = fakeMediaBatch({
        routes: [{ match: "encode(preview_digest,'hex') AS digest", reply: () => [row] }],
      })

      assert.deepEqual(await previewRenders(client, [testId('8', 2), RENDER]), [
        { id: testId('8', 2), state: 'gone' },
        row,
      ])
    })
  })

  describe('rendering', () => {
    test('a claimed view is rendered from its page and both pictures published', async (t) => {
      const { outcome, asked, published, last, written } = await step(t, {})

      assert.strictEqual(outcome, 'rendered')
      assert.deepEqual(asked, [
        {
          digest: photoDigest(1),
          bytes: Buffer.from(photoDigest(1)),
          ...PAGE,
          recipe,
          marks: null,
        },
      ])
      assert.deepEqual(published(), ['view', 'thumb'])
      const [, , view, , , thumb, state] = last!.values
      assert.deepEqual(
        [view, thumb].map((digest) => (digest as Buffer).toString('hex')),
        [digestOf('view'), digestOf('thumb')],
      )
      assert.strictEqual(state, 'ready')
      assert.strictEqual(written('ui_event')[0]!.kind, 'processing_changed')
    })

    test('a preview is rendered with its marks and publishes only itself', async (t) => {
      const marks = bytesOf([])
      const preview = claimable({
        purpose: 'preview',
        marks_bytes: marks,
        marks_digest: sha256(marks),
      })
      const { asked, published } = await step(t, { renders: [preview] }, async () => ({
        ...READY,
        preview: image('preview'),
      }))

      assert.deepEqual(asked[0]!.marks, [])
      assert.deepEqual(published(), ['preview'])
    })

    test('an empty queue is idle', async (t) => {
      const { outcome, asked } = await step(t, { renders: [] })

      assert.strictEqual(outcome, 'idle')
      assert.lengthOf(asked, 0)
    })

    test('a batch being edited or a photo just removed is passed over', async (t) => {
      const [busy, removed] = [testId('b', 8), testId('8', 8)]
      const { outcome, last } = await step(t, {
        renders: [
          claimable({ id: testId('8', 9), batch_id: busy }),
          claimable({ id: removed }),
          claimable(),
        ],
        busy: [busy],
        removed: [removed],
      })

      assert.strictEqual(outcome, 'rendered')
      assert.strictEqual(last!.values[0], RENDER)
      const only = await step(t, { renders: [claimable({ id: removed })], removed: [removed] })
      assert.strictEqual(only.outcome, 'idle')
      assert.lengthOf(only.updates, 0)
    })

    test('a busy decoder gives the attempt back', async (t) => {
      const logs = captureLogs(t)
      const { outcome, last } = await step(t, {}, failing(new DecoderDispatcherBusyError()))

      assert.strictEqual(outcome, 'retrying')
      assert.include(last!.text, 'attempts=attempts-1')
      assert.deepEqual(last!.values[2], RETRY_AT)
      assert.lengthOf(logs.records, 0)
    })

    test('a failed attempt is logged and waits, and the last one fails the render', async (t) => {
      const logs = captureLogs(t)
      const attempt = (attempts: number) =>
        step(t, { renders: [claimable({ attempts })] }, failing(new Error('decoder_interrupted')))

      const first = await attempt(0)
      const final = await attempt(MAX_RENDER_ATTEMPTS - 1)

      assert.strictEqual(first.outcome, 'retrying')
      assert.deepEqual(first.last!.values, [RENDER, RETRY_AT])
      assert.strictEqual(final.outcome, 'failed')
      assert.deepEqual(final.last!.values, [RENDER, 'failed'])
      assert.deepEqual(
        logs.records.map(({ event }) => event),
        ['figure_render_attempt_failed', 'figure_render_attempt_failed'],
      )
    })

    test('a render that used its attempts and lost its lease fails unrendered', async (t) => {
      const { outcome, asked, last } = await step(t, {
        renders: [claimable({ attempts: MAX_RENDER_ATTEMPTS })],
      })

      assert.strictEqual(outcome, 'failed')
      assert.lengthOf(asked, 0)
      assert.deepEqual(last!.values, [RENDER, 'failed'])
    })

    test('a page that is gone or another size, or a malformed view, fails at once', async (t) => {
      const outcomes = [
        await step(t, { page: null }),
        await step(t, { page: { width: 641, height: 480 } }),
        await step(t, {}, async () => ({ state: 'malformed' })),
      ]

      for (const { outcome, last, published } of outcomes) {
        assert.strictEqual(outcome, 'failed')
        assert.deepEqual(last!.values, [RENDER, 'failed'])
        assert.lengthOf(published(), 0)
      }
    })

    test('a consumer whose lease was taken over publishes nothing', async (t) => {
      const { published, updates } = await step(t, { owned: false })

      assert.lengthOf(published(), 0)
      // Only the lease it took at the start.
      assert.lengthOf(updates, 1)
    })
  })

  describe('sweeping', () => {
    const released = { digest: digestOf('view'), released: '2026-01-01 00:00:00+00' }

    /** A blob released by the last render that used it. */
    function release({
      current = true,
      referenced = false,
      collected = true,
      present = false,
    } = {}) {
      const db = fakeMediaBatch({
        routes: [
          {
            match: 'SELECT 1 FROM public.processing_figure_blob_release',
            reply: () => (current ? [{}] : []),
          },
          { match: 'AS referenced', reply: () => [{ referenced }] },
          { match: 'DELETE FROM public.processing_figure_blob_release', reply: () => [] },
        ],
      })
      const store = {
        collect: async () => collected,
        has: async () => present,
      } as unknown as BlobStore
      const cleared = () =>
        db.queries.some(({ text }) => text.startsWith('DELETE FROM public.processing_figure_blob'))
      return { run: () => collectReleasedBlob(db.pool, store, released), cleared }
    }

    test('a released blob is collected and its release cleared', async () => {
      const { run, cleared } = release()

      assert.isTrue(await run())
      assert.isTrue(cleared())
    })

    test('a blob used again or already gone only clears its release', async () => {
      for (const state of [{ referenced: true }, { collected: false, present: false }]) {
        const { run, cleared } = release(state)
        assert.isFalse(await run())
        assert.isTrue(cleared())
      }
    })

    test('a file too young, or a release made again since, waits for a later sweep', async () => {
      for (const state of [{ collected: false, present: true }, { current: false }]) {
        const { run, cleared } = release(state)
        assert.isFalse(await run())
        assert.isFalse(cleared())
      }
    })

    test('a sweep deletes, returns removed photos’ views to the queue, and counts both', async (t) => {
      useClock(t, manualClock().clock)
      const digests = { view_digest: sha256('b'), thumb_digest: sha256('a') }
      const [free, busy] = [FAKE_BATCH, testId('b', 8)]
      const db = fakeMediaBatch({
        routes: [
          {
            match: 'DELETE FROM public.processing_figure_render r',
            reply: () => [{ ...digests, preview_digest: null }],
          },
          {
            match: 'SELECT DISTINCT r.batch_id',
            reply: () => [{ batch_id: free }, { batch_id: busy }],
          },
          // A batch's revision lock is free unless it is being edited; every blob lock is free.
          { match: 'pg_try_advisory_xact_lock', reply: ([id]) => [{ locked: id !== busy }] },
          {
            match: 'SELECT r.id, r.view_digest, r.thumb_digest',
            reply: () => [{ id: RENDER, ...digests }],
          },
          { match: /^UPDATE public\.processing_figure_render/, reply: () => [] },
          { match: 'INSERT INTO public.processing_figure_blob_release', reply: () => [] },
          { match: 'released_at::text AS released', reply: () => [] },
        ],
      })

      const swept = await sweepFigureRenders(db.pool, {} as BlobStore, db.binding)

      assert.deepEqual(swept, { deleted: 1, requeued: 1, collected: 0 })
      const recorded = db.queries.filter(({ text }) => text.startsWith('INSERT INTO public'))
      const sorted = [digests.view_digest, digests.thumb_digest].sort(Buffer.compare)
      assert.deepEqual(
        recorded.map(({ values }) => values[0]),
        [...sorted, ...sorted],
      )
    })
  })
})
