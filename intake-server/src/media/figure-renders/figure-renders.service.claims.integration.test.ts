import { useSystemClock, withClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { mediaEditor } from '#test/support/media-removal.ts'
import {
  fakeRenderer,
  figureQuestion,
  patternedPage,
  processingChanged,
  seedPages,
} from '#test/support/question-figures.ts'
import { DecoderDispatcherBusyError } from '#/media/dispatcher-client.ts'
import { transaction } from '#/db/database.ts'
import {
  enqueueFigureRenders,
  MAX_RENDER_ATTEMPTS,
  RENDER_LEASE_MS,
  figureRenderRuns,
  renderFigureStep,
  type FigureRenderRequest,
  type RenderView,
} from '#/media/figure-renders/figure-renders.service.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  type Setup,
  withFigureSession,
  accepted,
  fetched,
  outcomeOf,
  figureRender,
  stripRecipe,
  enqueueOne,
  untilBlockedBy,
  timeout,
  whileBatchEdited,
} from '#test/support/figure-session.ts'
import { backendPid } from '#test/support/pg-locks.ts'

useSystemClock()

describe('claiming figure renders', () => {
  test('render claims honour leases, recover an expired one, fail after three attempts and publish processing_changed', async (t) => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(
        await tools.ask(
          token,
          figureQuestion(lot, [
            photoFigure(),
            photoFigure({ region: { x: 0, y: 0, width: 100, height: 80 } }),
            photoFigure({ region: { x: 100, y: 100, width: 64, height: 48 } }),
          ]),
        ),
      )
      const [stale, flaky, exhausted] = await Promise.all(
        [1, 2, 3].map((index) => figureRender(setup, asked.id!, index)),
      )
      const t0 = new Date(Date.now() + 60_000)
      const at = (ms: number) => () => new Date(t0.getTime() + ms)
      // A consumer died holding the first render's lease; another holds the second's for an hour;
      // the third's last attempt died with its consumer.
      await fixture.db.pool.query(
        `UPDATE processing_figure_render SET lease_owner=$2, lease_expires_at=$3, attempts=1 WHERE id=$1`,
        [stale!.id, randomUUID(), new Date(t0.getTime() + RENDER_LEASE_MS)],
      )
      await fixture.db.pool.query(
        `UPDATE processing_figure_render SET lease_owner=$2, lease_expires_at=$3 WHERE id=$1`,
        [flaky!.id, randomUUID(), new Date(t0.getTime() + 3_600_000)],
      )
      await fixture.db.pool.query(
        `UPDATE processing_figure_render SET lease_owner=$2, lease_expires_at=$3, attempts=$4 WHERE id=$1`,
        [exhausted!.id, randomUUID(), new Date(t0.getTime() + 3_600_000), MAX_RENDER_ATTEMPTS],
      )
      const ok = fakeRenderer()
      const renderLog = captureLogs(t)
      const renderRuns = figureRenderRuns()
      const step = (clock: () => Date, render: RenderView = ok) =>
        withClock({ ...systemClock, wallNow: clock }, () =>
          renderFigureStep(media.pool, store, binding, render, renderRuns),
        )

      assert.strictEqual(await step(at(0)), 'idle', 'every lease is held')
      let events = await processingChanged(fixture, setup.batchId)
      assert.strictEqual(await step(at(RENDER_LEASE_MS)), 'rendered')
      const recovered = await figureRender(setup, asked.id!, 1)
      assert.deepEqual([recovered!.state, recovered!.attempts], ['ready', 2])
      assert.ok(recovered!.view && recovered!.thumb)
      assert.strictEqual(await processingChanged(fixture, setup.batchId), events + 1)
      assert.strictEqual(await step(at(RENDER_LEASE_MS)), 'idle')

      // A busy dispatcher ran nothing, so the second render is claimed again without spending
      // its attempts, however often the slot is taken.
      await fixture.db.pool.query(
        'UPDATE processing_figure_render SET lease_owner=NULL, lease_expires_at=NULL WHERE id=$1',
        [flaky!.id],
      )
      const busy: RenderView = async () => {
        throw new DecoderDispatcherBusyError()
      }
      for (const ms of [0, 6_000, 12_000, 18_000]) {
        assert.strictEqual(await step(at(RENDER_LEASE_MS + ms), busy), 'retrying')
      }
      const waited = await figureRender(setup, asked.id!, 2)
      assert.deepEqual([waited!.state, waited!.attempts], ['queued', 0])

      // The second render's renderer keeps failing: each failure frees the lease after a delay.
      await fixture.db.pool.query(
        'UPDATE processing_figure_render SET lease_owner=NULL, lease_expires_at=NULL WHERE id=$1',
        [flaky!.id],
      )
      const failing: RenderView = async () => {
        throw new Error('decoder_dispatch_refused')
      }
      events = await processingChanged(fixture, setup.batchId)
      const outcomes = []
      for (const ms of [0, 1_000, 6_000, 12_000]) {
        outcomes.push(await step(at(RENDER_LEASE_MS + ms), failing))
      }
      assert.deepEqual(outcomes, ['retrying', 'idle', 'retrying', 'failed'])
      // The first failed attempt is recorded with the renderer's error as its cause; the request
      // then fails for good, which is not a recovery.
      const [retried, ...rest] = renderLog.records
      assert.deepEqual(rest, [])
      assert.strictEqual(retried.event, 'figure_render_attempt_failed')
      assert.strictEqual(retried.render_id, flaky!.id)
      assert.strictEqual(retried.batch_id, setup.batchId)
      assert.strictEqual(
        (retried.error as { cause: { message: string } }).cause.message,
        'decoder_dispatch_refused',
      )
      const failed = await figureRender(setup, asked.id!, 2)
      assert.deepEqual([failed!.state, failed!.attempts], ['failed', MAX_RENDER_ATTEMPTS])
      assert.strictEqual(await processingChanged(fixture, setup.batchId), events + 1)

      // A render whose last attempt's lease expired settles as failed when claimed.
      events = await processingChanged(fixture, setup.batchId)
      assert.strictEqual(await step(at(3_600_000)), 'failed')
      const settled = await figureRender(setup, asked.id!, 3)
      assert.deepEqual([settled!.state, settled!.attempts], ['failed', MAX_RENDER_ATTEMPTS])
      assert.strictEqual(await processingChanged(fixture, setup.batchId), events + 1)
      assert.strictEqual(ok.calls.length, 1)
    })
  })

  test('a render is not claimed while its photo’s removal holds the batch, nor once it commits', async () => {
    await withFigureSession(async (setup) => {
      const { tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()])))
      const renderer = fakeRenderer()

      const during = await whileBatchEdited(setup, true, () =>
        renderFigureStep(media.pool, store, binding, renderer),
      )
      assert.strictEqual(during, 'idle', 'the batch being edited is skipped, not waited for')
      assert.strictEqual(await renderFigureStep(media.pool, store, binding, renderer), 'idle')
      assert.strictEqual(renderer.calls.length, 0)
      const waitingView = (await figureRender(setup, asked.id!, 1))!
      assert.deepEqual([waitingView.state, waitingView.attempts], ['queued', 0])
    })
  })

  test('a consumer claims the next render while another consumer holds the first in the queue', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(
        await tools.ask(
          token,
          figureQuestion(lot, [
            photoFigure(),
            photoFigure({ region: { x: 0, y: 0, width: 100, height: 80 } }),
          ]),
        ),
      )
      const holding = await fixture.db.pool.connect()
      let held: string
      try {
        await holding.query('BEGIN')
        // The render a claim would take first, in the claim's own order.
        const first = await holding.query<{ id: string }>(
          `SELECT id FROM processing_figure_render WHERE state='queued'
         ORDER BY (purpose='preview') DESC, created_at, id LIMIT 1 FOR UPDATE`,
        )
        held = first.rows[0]!.id
        assert.strictEqual(
          await renderFigureStep(media.pool, store, binding, fakeRenderer()),
          'rendered',
        )
      } finally {
        await holding.query('ROLLBACK').catch(() => undefined)
        holding.release()
      }
      const views = [
        (await figureRender(setup, asked.id!, 1))!,
        (await figureRender(setup, asked.id!, 2))!,
      ]
      assert.deepEqual(views.map((view) => [view.id === held, view.state]).sort(), [
        [false, 'ready'],
        [true, 'queued'],
      ])
    })
  })

  test('a batch being edited holds up no other batch’s renders, however many it has queued', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, media, store, binding } = setup
      const photoRecipe = (batch: { version: string; source: { sha256: string } }, x: number) => ({
        version: 'bench-intake-view/1' as const,
        source_version_id: batch.version,
        source_digest: batch.source.sha256,
        page: 1,
        page_width: 320,
        page_height: 240,
        view: {
          region: { x, y: 0, width: 32, height: 24 },
          quarter_turns: 0 as const,
          straighten_millidegrees: 0,
        },
      })
      // More queued renders in the edited batch than any fixed window of candidates would hold.
      await transaction(fixture.runner.pool, (client) =>
        enqueueFigureRenders(
          client,
          setup.batchId,
          Array.from({ length: 12 }, (_, x) => ({ recipe: photoRecipe(setup.photo, x) })),
        ),
      )
      const other = await fixture.seedCapture()
      const otherPhoto = await seedPages(fixture, store, other.batch.id, {
        label: 'IMG_5000',
        mediaType: 'image/png',
        pages: [await patternedPage(320, 240, 6)],
      })
      await transaction(fixture.runner.pool, (client) =>
        enqueueFigureRenders(client, other.batch.id, [{ recipe: photoRecipe(otherPhoto, 0) }]),
      )

      const editing = await fixture.db.pool.connect()
      try {
        await editing.query('BEGIN')
        await editing.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('bench-media-batch/1:' || $1, 0))",
          [setup.batchId],
        )
        assert.strictEqual(
          await renderFigureStep(media.pool, store, binding, fakeRenderer()),
          'rendered',
        )
      } finally {
        await editing.query('ROLLBACK').catch(() => undefined)
        editing.release()
      }
      const states = await fixture.db.pool.query<{ batch_id: string; state: string }>(
        'SELECT batch_id, state FROM processing_figure_render ORDER BY batch_id, state',
      )
      const ready = states.rows.filter((row) => row.state === 'ready')
      assert.deepEqual(
        ready.map((row) => row.batch_id),
        [other.batch.id],
      )
    })
  })

  test('the claim keeps the queue’s order across batches: an older preview elsewhere goes before a newer one', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, media, store, binding } = setup
      const recipe = (batch: { version: string; source: { sha256: string } }, x: number) => ({
        version: 'bench-intake-view/1' as const,
        source_version_id: batch.version,
        source_digest: batch.source.sha256,
        page: 1,
        page_width: 320,
        page_height: 240,
        view: {
          region: { x, y: 0, width: 32, height: 24 },
          quarter_turns: 0 as const,
          straighten_millidegrees: 0,
        },
      })
      const other = await fixture.seedCapture()
      const otherPhoto = await seedPages(fixture, store, other.batch.id, {
        label: 'IMG_5001',
        mediaType: 'image/png',
        pages: [await patternedPage(320, 240, 7)],
      })
      // An old view and, later, a newer preview in this batch; between them a preview elsewhere.
      const enqueue = (batchId: string, request: FigureRenderRequest) =>
        transaction(fixture.runner.pool, (client) =>
          enqueueFigureRenders(client, batchId, [request]),
        )
      await enqueue(setup.batchId, { recipe: recipe(setup.photo, 0) })
      const [olderPreview] = await enqueue(other.batch.id, {
        recipe: recipe(otherPhoto, 1),
        marks: [],
      })
      await enqueue(setup.batchId, { recipe: recipe(setup.photo, 2), marks: [] })

      assert.strictEqual(
        await renderFigureStep(media.pool, store, binding, fakeRenderer()),
        'rendered',
      )
      const ready = await fixture.db.pool.query<{ id: string }>(
        "SELECT id FROM processing_figure_render WHERE state='ready'",
      )
      assert.deepEqual(
        ready.rows.map((row) => row.id),
        [olderPreview],
      )
    })
  })

  /**
   * A pool whose checked-out clients pause once, after the claim's candidate query returns, until
   * `open` is called. `paused` resolves with the chosen render's ID. Each client's own methods are
   * restored before it goes back to the pool.
   */
  function pausedAfterCandidate(pool: Pool) {
    let reached!: (renderId: string) => void
    const paused = new Promise<string>((resolve) => {
      reached = resolve
    })
    let open!: () => void
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const proxy = new Proxy(pool, {
      get(target, property) {
        if (property !== 'connect') {
          const value = Reflect.get(target, property, target) as unknown
          return typeof value === 'function' ? value.bind(target) : value
        }
        return async () => {
          const client = await target.connect()
          const query = client.query.bind(client)
          const release = client.release.bind(client)
          let pausedOnce = false
          const pausing = async (...args: unknown[]) => {
            const result = (await (query as (...input: unknown[]) => Promise<unknown>)(
              ...args,
            )) as {
              rows?: { id?: string }[]
            }
            const text = typeof args[0] === 'string' ? args[0] : ''
            if (!pausedOnce && text.includes('NOT (r.batch_id = ANY')) {
              pausedOnce = true
              reached(result.rows?.[0]?.id ?? '')
              await gate
            }
            return result
          }
          client.query = pausing as typeof client.query
          client.release = (error?: Error | boolean) => {
            client.query = query
            client.release = release
            return release(error)
          }
          return client
        }
      },
    })
    return { pool: proxy, paused, open }
  }

  /** Waits for the claim to pause, failing if it finishes first or takes longer than ten seconds. */
  async function untilPaused(
    claim: { paused: Promise<string> },
    claiming: Promise<PromiseSettledResult<string>>,
  ) {
    const deadline = timeout(10_000, 'deadline' as const)
    try {
      return await Promise.race([
        claim.paused,
        claiming.then(() => 'finished' as const),
        deadline.done,
      ])
    } finally {
      deadline.cancel()
    }
  }

  /** Two batches: this one's photo render first in the queue, then another batch's render. */
  async function twoBatchRenders(setup: Setup, otherAttempts: number) {
    const { fixture, store } = setup
    const first = await enqueueOne(setup, setup.batchId, { recipe: stripRecipe(setup.photo, 0) })
    const other = await fixture.seedCapture()
    const otherPhoto = await seedPages(fixture, store, other.batch.id, {
      label: 'IMG_5002',
      mediaType: 'image/png',
      pages: [await patternedPage(320, 240, 8)],
    })
    const second = await enqueueOne(setup, other.batch.id, { recipe: stripRecipe(otherPhoto, 0) })
    await fixture.db.pool.query('UPDATE processing_figure_render SET attempts=$2 WHERE id=$1', [
      second,
      otherAttempts,
    ])
    const stream = await fixture.db.pool.query<{ stream_id: string }>(
      'SELECT stream_id FROM capture_batch WHERE id=$1',
      [other.batch.id],
    )
    return { first, second, otherStream: stream.rows[0]!.stream_id }
  }

  /** Whether another transaction can take the render row and its batch's lock without waiting. */
  async function lockableNow(setup: Setup, renderId: string) {
    const probe = await setup.fixture.db.pool.connect()
    try {
      await probe.query('BEGIN')
      await probe.query('SELECT 1 FROM processing_figure_render WHERE id=$1 FOR UPDATE NOWAIT', [
        renderId,
      ])
      const batch = await probe.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('bench-media-batch/1:' || $1, 0)) AS locked`,
        [setup.batchId],
      )
      return batch.rows[0]!.locked
    } finally {
      await probe.query('ROLLBACK').catch(() => undefined)
      probe.release()
    }
  }

  test('a claim waiting to settle another batch’s exhausted render holds no lock on a busy batch’s render it passed over', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, media, store, binding } = setup
      const { first, otherStream } = await twoBatchRenders(setup, MAX_RENDER_ATTEMPTS)
      const editing = await fixture.db.pool.connect()
      const writer = await fixture.db.pool.connect()
      let claiming: Promise<PromiseSettledResult<string>> | undefined
      let rowFree = false
      try {
        await editing.query('BEGIN')
        await editing.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('bench-media-batch/1:' || $1, 0))",
          [setup.batchId],
        )
        await writer.query('BEGIN')
        await writer.query('SELECT 1 FROM ui_stream WHERE id=$1 FOR UPDATE', [otherStream])
        claiming = outcomeOf(renderFigureStep(media.pool, store, binding, fakeRenderer()))
        await untilBlockedBy(setup, await backendPid(writer), 'the exhausted render’s settlement')
        const probe = await fixture.db.pool.connect()
        try {
          await probe.query('BEGIN')
          const locked = await probe.query(
            'SELECT 1 FROM processing_figure_render WHERE id=$1 FOR UPDATE NOWAIT',
            [first],
          )
          rowFree = locked.rowCount === 1
        } finally {
          await probe.query('ROLLBACK').catch(() => undefined)
          probe.release()
        }
      } finally {
        await writer.query('ROLLBACK').catch(() => undefined)
        writer.release()
        await editing.query('ROLLBACK').catch(() => undefined)
        editing.release()
        await claiming
      }
      assert.ok(rowFree)
      assert.deepEqual(await claiming, { status: 'fulfilled', value: 'failed' })
    })
  })

  test('a claim that rejected a render whose photo was just removed holds neither its row nor its batch while it waits elsewhere', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, media, store, binding } = setup
      const { first, otherStream } = await twoBatchRenders(setup, MAX_RENDER_ATTEMPTS)
      const writer = await fixture.db.pool.connect()
      const claim = pausedAfterCandidate(media.pool)
      let claiming: Promise<PromiseSettledResult<string>> | undefined
      let paused: string | undefined
      let batchFree: boolean | undefined
      try {
        await writer.query('BEGIN')
        await writer.query('SELECT 1 FROM ui_stream WHERE id=$1 FOR UPDATE', [otherStream])
        claiming = outcomeOf(renderFigureStep(claim.pool, store, binding, fakeRenderer()))
        paused = await untilPaused(claim, claiming)
        assert.strictEqual(paused, first, 'the claim paused on the removed photo’s render')
        await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
          kind: 'remove',
          evidence_ids: [setup.photo.evidence],
        })
        claim.open()
        await untilBlockedBy(setup, await backendPid(writer), 'the exhausted render’s settlement')
        batchFree = await lockableNow(setup, first)
      } finally {
        claim.open()
        await writer.query('ROLLBACK').catch(() => undefined)
        writer.release()
        await claiming
      }
      assert.strictEqual(batchFree, true)
      assert.deepEqual(await claiming, { status: 'fulfilled', value: 'failed' })
    })
  })

  test('a photo removed after the claim chose its render is not rendered, and the next render is taken', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, media, store, binding } = setup
      const removed = await enqueueOne(setup, setup.batchId, {
        recipe: stripRecipe(setup.photo, 0),
      })
      const next = await enqueueOne(setup, setup.batchId, {
        recipe: {
          ...stripRecipe(setup.noticed, 0),
          page_width: 240,
          page_height: 180,
        },
      })
      const claim = pausedAfterCandidate(media.pool)
      const renderer = fakeRenderer()
      let claiming: Promise<PromiseSettledResult<string>> | undefined
      let paused: string | undefined
      try {
        claiming = outcomeOf(renderFigureStep(claim.pool, store, binding, renderer))
        paused = await untilPaused(claim, claiming)
        assert.strictEqual(paused, removed, 'the claim paused on the removed photo’s render')
        await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
          kind: 'remove',
          evidence_ids: [setup.photo.evidence],
        })
      } finally {
        claim.open()
        await claiming
      }
      assert.deepEqual(await claiming, { status: 'fulfilled', value: 'rendered' })
      assert.deepEqual(
        renderer.calls.map((call) => call.recipe.source_version_id),
        [setup.noticed.version],
      )
      const rows = await fixture.db.pool.query<{
        id: string
        state: string
        attempts: number
        lease: string | null
      }>(
        'SELECT id, state, attempts, lease_owner AS lease FROM processing_figure_render WHERE id = ANY($1)',
        [[removed, next]],
      )
      const byId = new Map(rows.rows.map((row) => [row.id, row]))
      assert.deepEqual(
        [byId.get(removed)!.state, byId.get(removed)!.attempts, byId.get(removed)!.lease],
        ['queued', 0, null],
      )
      assert.strictEqual(byId.get(next)!.state, 'ready')
    })
  })
})
