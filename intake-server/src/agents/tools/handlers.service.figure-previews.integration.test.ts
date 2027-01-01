import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import sharp from 'sharp'
import pg, { type PoolClient } from 'pg'
import { deferred, sha256Hex } from '@invimport/test-kit'
import { mediaEditor } from '#test/support/media-removal.ts'
import { fakeRenderer, figureQuestion, storedFigures } from '#test/support/question-figures.ts'
import { lockBlob } from '#/media/blobs/blob-locks.service.ts'
import { FIGURE_PREVIEW_MAX_BYTES, sessionTools } from '#/agents/tools/handlers.service.ts'
import {
  MAX_PENDING_PREVIEWS,
  sweepFigureRenders,
} from '#/media/figure-renders/figure-renders.service.ts'
import {
  withFigureSession,
  refusal,
  accepted,
  fetched,
  consumer,
  renderRows,
} from '#test/support/figure-session.ts'

useSystemClock()

describe('previewing a question’s figures', () => {
  test('a preview returns its marked renders within the image budget, stores no question, and edited marks render again', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, pageTwoFigure, context } = setup
      await fetched(setup, setup.photo)
      await fetched(setup, setup.document, 2)
      const renderer = fakeRenderer()
      const stop = consumer(setup, renderer)
      try {
        const run = sha256Hex(Buffer.from(token))
        const budgetBefore = context.imageBudget.get(run) ?? 0
        const figures = [photoFigure(), pageTwoFigure()]

        const output = await tools.ask(token, figureQuestion(lot, figures, true))

        const first = accepted(output)
        assert.strictEqual(first.id, undefined)
        assert.strictEqual(output.images?.length, 2)
        const bytes = output.images!.map((image) => Buffer.from(image.base64, 'base64'))
        assert.deepEqual(
          first.preview?.map((entry) => [entry.figure, entry.sha256]),
          bytes.map((image, index) => [index + 1, sha256Hex(image)]),
        )
        for (const [index, image] of bytes.entries()) {
          const decoded = await sharp(image).metadata()
          assert.deepEqual(
            [decoded.width, decoded.height],
            [first.preview![index]!.width, first.preview![index]!.height],
          )
        }
        const total = bytes.reduce((sum, image) => sum + image.length, 0)
        assert.ok(total <= FIGURE_PREVIEW_MAX_BYTES)
        assert.strictEqual((context.imageBudget.get(run) ?? 0) - budgetBefore, total)
        assert.ok(renderer.calls.every((call) => call.marks !== null && call.marks.length === 1))
        assert.deepEqual(await storedFigures(fixture, setup.session.job, setup.batchId), {
          questions: 0,
          figures: 0,
          views: 0,
          previews: 2,
          outbox: 0,
        })

        // The same marks reuse their renders; edited marks render again.
        const again = await tools.ask(token, figureQuestion(lot, figures, true))
        assert.deepEqual(
          accepted(again).preview?.map((entry) => entry.sha256),
          first.preview?.map((entry) => entry.sha256),
        )
        assert.strictEqual(renderer.calls.length, 2)
        const edited = [photoFigure(), pageTwoFigure({ label: 'Pin 1 notch' })]
        const redone = accepted(await tools.ask(token, figureQuestion(lot, edited, true)))
        assert.strictEqual(renderer.calls.length, 3)
        assert.deepEqual(renderer.calls.at(-1)!.marks?.[0], {
          kind: 'box',
          geometry: { x: 2000, y: 2500, width: 5000, height: 4000 },
          label: 'Pin 1 notch',
        })
        assert.strictEqual(redone.preview![0]!.sha256, first.preview![0]!.sha256)
        assert.notStrictEqual(redone.preview![1]!.sha256, first.preview![1]!.sha256)
        assert.strictEqual((await renderRows(setup, 'preview')).length, 3)

        // Asking for real stores the question and queues the operator's unmarked views.
        accepted(await tools.ask(token, figureQuestion(lot, edited)))
        const stored = await storedFigures(fixture, setup.session.job, setup.batchId)
        assert.deepEqual([stored.questions, stored.figures, stored.views], [1, 2, 2])
      } finally {
        await stop()
      }
    })
  })

  test('a preview not rendered in time is retryable with no images, and too many waiting previews are refused as busy', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, token, lot, photoFigure, context } = setup
      await fetched(setup, setup.photo)
      // No render consumer runs, so every preview stays queued.
      const tools = sessionTools({ ...context, figurePreviewWaitMs: 60 })
      const preview = (labels: string[]) =>
        tools.ask(
          token,
          figureQuestion(
            lot,
            labels.map((label) => photoFigure({ label })),
            true,
          ),
        )

      const late = await preview(['Pending 0'])
      assert.strictEqual(refusal(late).error, 'preview_not_ready')
      assert.strictEqual(late.images, undefined)
      assert.strictEqual(context.imageBudget.size, 1, 'only the fetch spent image budget')

      let label = 1
      const labels = (count: number) => Array.from({ length: count }, () => `Pending ${label++}`)
      for (const count of [5, 5, 5, 4]) {
        assert.strictEqual(refusal(await preview(labels(count))).error, 'preview_not_ready')
      }
      assert.strictEqual((await renderRows(setup, 'preview')).length, MAX_PENDING_PREVIEWS)

      const busy = refusal(await preview(labels(1)))
      assert.strictEqual(busy.error, 'preview_busy')
      assert.strictEqual((await renderRows(setup, 'preview')).length, MAX_PENDING_PREVIEWS)
      assert.deepEqual(await storedFigures(fixture, setup.session.job, setup.batchId), {
        questions: 0,
        figures: 0,
        views: 0,
        previews: MAX_PENDING_PREVIEWS,
        outbox: 0,
      })
    })
  })

  test('a preview that settles after its wait is still not ready, and one swept while waiting says its photo went', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, token, lot, photoFigure, context } = setup
      await fetched(setup, setup.photo)

      // Settles about 60 ms after the 60 ms wait, before the next 200 ms poll would have read it.
      const renderer = fakeRenderer()
      const slow: typeof renderer = Object.assign(
        async (input: Parameters<typeof renderer>[0]) => {
          await new Promise((resolve) => setTimeout(resolve, 120))
          return renderer(input)
        },
        { calls: renderer.calls },
      )
      const stop = consumer(setup, slow)
      try {
        const waiting = sessionTools({ ...context, figurePreviewWaitMs: 60 })
        const late = await waiting.ask(token, figureQuestion(lot, [photoFigure()], true))
        assert.strictEqual(refusal(late).error, 'preview_not_ready')
        assert.strictEqual(late.images, undefined)
      } finally {
        await stop()
      }

      // No consumer: the preview stays queued until the sweep deletes it mid-wait.
      const patient = sessionTools({ ...context, figurePreviewWaitMs: 10_000 })
      const sweptWhileWaiting = async (label: string, before?: () => Promise<void>) => {
        const asking = patient.ask(token, figureQuestion(lot, [photoFigure({ label })], true))
        let swept = 0
        for (let tries = 0; swept === 0 && tries < 200; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 20))
          const queued = await fixture.db.pool.query(
            `SELECT 1 FROM processing_figure_render WHERE purpose='preview' AND state='queued'`,
          )
          if (!queued.rowCount) {
            continue
          }
          await before?.()
          const deleted = await fixture.db.pool.query(
            `DELETE FROM processing_figure_render WHERE purpose='preview' AND state='queued'`,
          )
          swept = deleted.rowCount ?? 0
        }
        assert.ok(swept > 0)
        return asking
      }

      // Expired while its photo is still there: asked again, it renders afresh.
      const expired = await sweptWhileWaiting('Expired')
      assert.strictEqual(refusal(expired).error, 'preview_not_ready')
      assert.strictEqual(expired.images, undefined)

      // Swept because its photo was removed: the agent is told the photo went.
      const gone = await sweptWhileWaiting('Removed', async () => {
        await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
          kind: 'remove',
          evidence_ids: [setup.photo.evidence],
        })
      })
      assert.strictEqual(refusal(gone).error, 'media_evidence_removed')
      assert.strictEqual(gone.images, undefined)
    })
  })

  test('a preview whose checkout or state read is slower than its wait answers in time, closes the read at the deadline and sends no SQL after it', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, token, lot, photoFigure, context } = setup
      await fetched(setup, setup.photo)
      const stop = consumer(setup, fakeRenderer())
      const waitMs = 300
      // Every other connection the role may open, taken before the timed preview and held while
      // its read blocks, so cancelling the read can't rely on a new session.
      const held: PoolClient[] = []
      // The role's connections beyond the pool's own, held the same way.
      const outside: pg.Client[] = []

      const releaseHeld = async () => {
        for (const connection of held.splice(0)) {
          connection.release()
        }
        // Closed before the fixture drops its database.
        await Promise.allSettled(outside.splice(0).map((connection) => connection.end()))
      }

      try {
        // `blocked`: part of the wait goes before the read, then the read blocks in the database
        // with the role at its connection limit.
        // `gone`: the late read would find its render deleted and ask about removals.
        for (const slow of ['checkout', 'blocked', 'gone'] as const) {
          let released = 0
          let discarded = 0
          let checkedOut = 0
          let stateCheckoutAt = 0
          let discardedAt = 0
          let stateReadsDone = false
          let resolveStateReadsDone: (() => void) | undefined
          const stateReadsFinished = new Promise<void>((resolve) => {
            resolveStateReadsDone = resolve
          })
          let sleepingBackend = 0
          let atLimit = false
          let sleepSeen = false
          const slowGate = deferred<void>()
          const lateStatements: string[] = []
          // Checkouts after the ask's own transaction are the preview's state reads.
          const slowPool = new Proxy(context.pool, {
            get(target, property) {
              if (property === 'connect') {
                return async () => {
                  const client = await target.connect()
                  checkedOut += 1
                  const readsState = checkedOut > 1
                  if (readsState && slow === 'checkout') {
                    await slowGate.promise
                    stateReadsDone = true
                    resolveStateReadsDone?.()
                  }
                  if (readsState && !stateCheckoutAt) {
                    stateCheckoutAt = Date.now()
                  }
                  const release = client.release.bind(client)
                  client.release = (error?: Error | boolean) => {
                    released += 1
                    if (error) {
                      discarded += 1
                      discardedAt = Date.now()
                    }
                    release(error)
                  }
                  if (readsState) {
                    const query = client.query.bind(client) as (
                      ...args: unknown[]
                    ) => Promise<unknown>
                    ;(client as { query: unknown }).query = async (...args: unknown[]) => {
                      const statement = String(args[0])
                      if (stateReadsDone) {
                        lateStatements.push(statement)
                      }
                      const readsRenders = statement.includes(
                        'processing_figure_render WHERE id = ANY',
                      )
                      if (!readsRenders || slow === 'checkout') {
                        return query(...args)
                      }
                      try {
                        if (slow === 'blocked') {
                          await new Promise((resolve) => setTimeout(resolve, waitMs * 0.3))
                          const budget = await held[0].query<{ limit: number; open: number }>(
                            `SELECT r.rolconnlimit AS limit,
                             (SELECT count(*)::int FROM pg_stat_activity a
                              WHERE a.usename = current_user) AS open
                           FROM pg_roles r WHERE r.rolname = current_user`,
                          )
                          atLimit = budget.rows[0].open === budget.rows[0].limit
                          sleepingBackend = (client as unknown as { processID: number }).processID
                          // Observed at once, so a cancelled sleep is never an unhandled rejection.
                          const sleep = query('SELECT pg_sleep(2)').then(
                            () => undefined,
                            (error: unknown) => error,
                          )
                          // Polled, since the sleep starts on its own connection a moment later.
                          for (let tries = 0; !sleepSeen && tries < 30; tries += 1) {
                            const seen = await fixture.db.pool.query(
                              `SELECT 1 FROM pg_stat_activity
                             WHERE pid = $1 AND query = 'SELECT pg_sleep(2)' AND state = 'active'`,
                              [sleepingBackend],
                            )
                            sleepSeen = (seen.rowCount ?? 0) > 0
                            if (!sleepSeen) {
                              await new Promise((resolve) => setTimeout(resolve, 5))
                            }
                          }
                          const failure = await sleep
                          if (failure) {
                            throw failure
                          }
                        } else {
                          await slowGate.promise
                          await fixture.db.pool.query(
                            `DELETE FROM processing_figure_render WHERE id = ANY($1::uuid[])`,
                            [(args[1] as unknown[])[0]],
                          )
                        }
                        return await query(...args)
                      } finally {
                        stateReadsDone = true
                        resolveStateReadsDone?.()
                      }
                    }
                  }
                  return client
                }
              }
              const value: unknown = Reflect.get(target, property, target)
              return typeof value === 'function' ? value.bind(target) : value
            },
          })
          if (slow === 'blocked') {
            while (held.length < (context.pool.options.max ?? 10) - 1) {
              held.push(await context.pool.connect())
            }
            const role = await fixture.db.pool.query<{ limit: number }>(
              'SELECT rolconnlimit AS limit FROM pg_roles WHERE rolname = $1',
              [fixture.runner.name],
            )
            while (outside.length < role.rows[0]!.limit - (context.pool.options.max ?? 10)) {
              const connection = new pg.Client({ connectionString: fixture.runner.url })
              await connection.connect()
              outside.push(connection)
            }
          }
          const tools = sessionTools({ ...context, pool: slowPool, figurePreviewWaitMs: waitMs })
          const started = Date.now()
          let late: Awaited<ReturnType<typeof tools.ask>>
          try {
            late = await tools.ask(
              token,
              figureQuestion(lot, [photoFigure({ label: `Slow ${slow}` })], true),
            )
            if (slow !== 'blocked') {
              assert.strictEqual(stateReadsDone, false, `${slow}: waited for the slow step`)
            }
          } finally {
            // A timer can fire just before the clock reaches its deadline, so let that pass first.
            await new Promise((resolve) => setTimeout(resolve, 20))
            slowGate.resolve()
          }
          const elapsed = Date.now() - started
          assert.strictEqual(refusal(late).error, 'preview_not_ready', slow)
          assert.strictEqual(late.images, undefined)
          assert.ok(elapsed < 1_000, `${slow}: answered after ${elapsed} ms`)
          if (slow === 'blocked') {
            // The role was at its limit and the backend was sleeping; it stops well before the
            // two-second sleep would end itself, seen from another connection.
            assert.ok(atLimit, 'the role is at its connection limit')
            assert.ok(sleepSeen, 'the read was blocked in the database')
            await new Promise((resolve) => setTimeout(resolve, 300))
            const sleeping = await fixture.db.pool.query(
              `SELECT 1 FROM pg_stat_activity
             WHERE pid = $1 AND query = 'SELECT pg_sleep(2)' AND state = 'active'`,
              [sleepingBackend],
            )
            assert.strictEqual(sleeping.rowCount, 0, 'the blocked read is cancelled on the server')
            await releaseHeld()
          }
          // The slow step ends on its own; nothing more is sent and every connection is returned.
          await stateReadsFinished
          await new Promise((resolve) => setTimeout(resolve, 50))
          assert.ok(stateReadsDone, `${slow}: the slow step finished`)
          assert.deepEqual(lateStatements, [], `${slow}: no statement after the wait`)
          assert.strictEqual(released, checkedOut, `${slow}: every connection returned`)
          // A read cut off at the deadline loses its connection then, however long it would run.
          assert.strictEqual(
            discarded,
            slow === 'checkout' ? 0 : 1,
            `${slow}: discarded connections`,
          )
          if (slow !== 'checkout') {
            const heldFor = discardedAt - stateCheckoutAt
            assert.ok(heldFor <= waitMs + 100, `${slow}: connection held ${heldFor} ms`)
          }
        }
      } finally {
        try {
          await releaseHeld()
        } finally {
          await stop()
        }
      }
    })
  })

  test('a connection lost during a preview poll fails the call, not the process', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, token, lot, photoFigure, context } = setup
      await fetched(setup, setup.photo)
      let checkedOut = 0
      const losing = new Proxy(context.pool, {
        get(target, property) {
          if (property === 'connect') {
            return async () => {
              const client = await target.connect()
              checkedOut += 1
              if (checkedOut > 1) {
                const query = client.query.bind(client) as (...args: unknown[]) => unknown
                ;(client as { query: unknown }).query = async (...args: unknown[]) => {
                  if (String(args[0]).includes('processing_figure_render WHERE id = ANY')) {
                    const pid = (client as unknown as { processID: number }).processID
                    await fixture.db.pool.query('SELECT pg_terminate_backend($1)', [pid])
                  }
                  return query(...args)
                }
              }
              return client
            }
          }
          const value: unknown = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const tools = sessionTools({ ...context, pool: losing, figurePreviewWaitMs: 5_000 })
      await expect(tools.ask(token, figureQuestion(lot, [photoFigure()], true))).rejects.toThrow()
      // Still running: the next call is answered.
      assert.strictEqual(
        refusal(await sessionTools(context).ask(token, figureQuestion(lot, [], true))).error,
        'validation_failed',
      )
    })
  })

  test('a preview asked again after a day is kept and answered, not swept from under the ask', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const stop = consumer(setup, fakeRenderer())
      try {
        accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()], true)))
        // A day and more later the same preview is asked for again.
        await fixture.db.pool.query(
          `UPDATE processing_figure_render SET requested_at=now() - interval '2 days'
         WHERE purpose='preview'`,
        )
        const again = await tools.ask(token, figureQuestion(lot, [photoFigure()], true))
        assert.strictEqual(again.images?.length, 1)
      } finally {
        await stop()
      }
      assert.strictEqual((await sweepFigureRenders(media.pool, store, binding)).deleted, 0)
      assert.strictEqual((await renderRows(setup, 'preview')).length, 1)
    })
  })

  test('an identical ask racing the sweep of its expired preview gets a fresh render', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const renderer = fakeRenderer()
      const first = consumer(setup, renderer)
      try {
        accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()], true)))
      } finally {
        await first()
      }
      const [expired] = await fixture.db.pool
        .query<{ id: string; digest: string }>(
          `UPDATE processing_figure_render SET requested_at=now() - interval '2 days'
       WHERE purpose='preview' RETURNING id, encode(preview_digest,'hex') AS digest`,
        )
        .then((result) => result.rows)

      // The sweep deletes the expired preview and stops at its blob lock, holding the row.
      const holder = await fixture.db.pool.connect()
      let asking: ReturnType<typeof tools.ask> | undefined
      let sweeping: ReturnType<typeof sweepFigureRenders> | undefined
      const waitingOn = async (pattern: string) => {
        for (let tries = 0; tries < 200; tries += 1) {
          const rows = await fixture.db.pool.query(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type IN ('Lock','advisory')
             AND query LIKE $1`,
            [pattern],
          )
          if (rows.rowCount) {
            return true
          }
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        return false
      }
      try {
        await holder.query('BEGIN')
        await lockBlob(holder, expired!.digest)
        sweeping = sweepFigureRenders(media.pool, store, binding)
        assert.ok(await waitingOn('%pg_advisory_xact_lock%'), 'the sweep waits at the blob lock')
        // The identical ask meets the row the sweep is deleting and waits for its outcome.
        asking = tools.ask(token, figureQuestion(lot, [photoFigure()], true))
        assert.ok(await waitingOn('INSERT INTO public.processing_figure_render%'), 'the ask waits')
      } finally {
        await holder.query('COMMIT').catch(() => undefined)
        holder.release()
      }
      const second = consumer(setup, renderer)
      try {
        assert.strictEqual((await sweeping!).deleted, 1)
        const answered = await asking!
        assert.strictEqual(answered.images?.length, 1)
      } finally {
        await second()
      }
      const rows = await renderRows(setup, 'preview')
      assert.strictEqual(rows.length, 1)
      assert.notStrictEqual(rows[0]!.id, expired!.id)
    })
  })
})
