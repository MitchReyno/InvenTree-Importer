import { useSystemClock, withClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash } from 'node:crypto'
import { stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { mediaEditor } from '#test/support/media-removal.ts'
import { fakeRenderer, figureQuestion } from '#test/support/question-figures.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { lockBlob } from '#/media/blobs/blob-locks.service.ts'
import { transaction } from '#/db/database.ts'
import {
  enqueueFigureRenders,
  renderFigureStep,
  sweepFigureRenders,
  collectReleasedBlob,
  type RenderView,
  type SweepOutcome,
} from '#/media/figure-renders/figure-renders.service.ts'
import {
  withFigureSession,
  accepted,
  fetched,
  consumer,
  outcomeOf,
  figureRender,
  stripRecipe,
  enqueueOne,
  untilBlockedBy,
  timeout,
  whileBatchEdited,
  findById,
} from '#test/support/figure-session.ts'
import { backendPid } from '#test/support/pg-locks.ts'

useSystemClock()

describe('sweeping figure renders', () => {
  test('the sweep deletes old previews and unreferenced views, queues a removed version’s question views again, and collects their blobs', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, pageTwoFigure, media, store, binding } =
        setup
      await fetched(setup, setup.photo)
      await fetched(setup, setup.document, 2)
      const asked = accepted(
        await tools.ask(token, figureQuestion(lot, [photoFigure(), pageTwoFigure()])),
      )
      // A view no question references, as left by a question that never committed its figures.
      const orphanRecipe = {
        version: 'bench-intake-view/1' as const,
        source_version_id: setup.photo.version,
        source_digest: setup.photo.source.sha256,
        page: 1,
        page_width: 320,
        page_height: 240,
        view: {
          region: { x: 0, y: 0, width: 32, height: 24 },
          quarter_turns: 2,
          straighten_millidegrees: 0,
        },
      }
      await transaction(fixture.runner.pool, (client) =>
        enqueueFigureRenders(client, setup.batchId, [{ recipe: orphanRecipe }]),
      )
      const stop = consumer(setup, fakeRenderer())
      try {
        const previewed = await tools.ask(token, figureQuestion(lot, [photoFigure()], true))
        accepted(previewed)
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const states = await fixture.db.pool.query<{ queued: number }>(
            "SELECT count(*)::int AS queued FROM processing_figure_render WHERE state='queued'",
          )
          if (states.rows[0]!.queued === 0) {
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
      } finally {
        await stop()
      }
      const outputs = await fixture.db.pool.query<{
        id: string
        purpose: string
        version_id: string
        digests: string[]
      }>(
        `SELECT id, purpose, version_id,
         array_remove(ARRAY[encode(view_digest,'hex'),encode(thumb_digest,'hex'),encode(preview_digest,'hex')],NULL) AS digests
       FROM processing_figure_render WHERE state='ready'`,
      )
      assert.strictEqual(
        outputs.rows.length,
        4,
        'two views, an orphan view and a preview are ready',
      )
      const kept = (await figureRender(setup, asked.id!, 1))!
      const removedView = (await figureRender(setup, asked.id!, 2))!
      const released = outputs.rows.filter((row) => row.id !== kept.id)
      const blobPath = (sha: string) => join(setup.root, 'blobs', 'objects', sha.slice(0, 2), sha)

      await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.document.evidence],
      })
      const first = await sweepFigureRenders(media.pool, store, binding)
      assert.deepEqual(first, { deleted: 0, requeued: 1, collected: 0 })
      assert.deepEqual(
        await figureRender(setup, asked.id!, 2),
        { id: removedView.id, state: 'queued', attempts: 0, view: null, thumb: null },
        'a question still shows it, so it waits for the photo to come back',
      )
      assert.deepEqual(
        await sweepFigureRenders(media.pool, store, binding),
        { deleted: 0, requeued: 0, collected: 0 },
        'a view already back in the queue is left alone',
      )
      const releaseRows = async () =>
        (
          await fixture.db.pool.query<{ digest: string }>(
            "SELECT encode(digest,'hex') AS digest FROM processing_figure_blob_release ORDER BY 1",
          )
        ).rows.map((row) => row.digest)
      assert.deepEqual(
        await releaseRows(),
        [...outputs.rows.find((row) => row.id === removedView.id)!.digests].sort(),
      )

      // A day later the preview and the orphan view go too; the referenced view stays. Their
      // files are a day old by then, so the same sweep collects every released blob.
      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      for (const sha of released.flatMap((row) => row.digests)) {
        await utimes(blobPath(sha), old, old)
      }
      const later = () => new Date(Date.now() + 25 * 60 * 60 * 1000)
      const second = await withClock({ ...systemClock, wallNow: later }, () =>
        sweepFigureRenders(media.pool, store, binding),
      )
      const releasedDigests = new Set(released.flatMap((row) => row.digests))
      assert.deepEqual(second, { deleted: 2, requeued: 0, collected: releasedDigests.size })
      assert.deepEqual(await releaseRows(), [])
      for (const sha of releasedDigests) {
        await expect(stat(blobPath(sha))).rejects.toMatchObject({ code: 'ENOENT' })
      }
      const remaining = await fixture.db.pool.query<{ id: string }>(
        'SELECT id FROM processing_figure_render ORDER BY id',
      )
      assert.deepEqual(
        remaining.rows.map((row) => row.id),
        [kept.id, removedView.id].sort(),
      )
      assert.ok((await stat(blobPath(kept.view!))).isFile())
      assert.ok((await stat(blobPath(kept.thumb!))).isFile())
    })
  })

  test('a restored photo’s question picture renders again after the sweep cleared it', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()])))
      const questionId = asked.id!
      const renderer = fakeRenderer()
      assert.strictEqual(await renderFigureStep(media.pool, store, binding, renderer), 'rendered')
      const first = (await figureRender(setup, questionId, 1))!
      const editor = mediaEditor(fixture.api.pool, fixture.config, setup.batchId)
      const figureState = async () => {
        const read = await fixture.http(`/batches/${setup.batchId}/processing`)
        assert.strictEqual(read.status, 200)
        const figures = findById(read.value, questionId)?.figures as ProcessingQuestionFigureDto[]
        return figures[0]!.state
      }
      const route = `${fixture.config.origin}/api/v1/batches/${setup.batchId}/processing/sessions/${setup.session.job}/questions/${questionId}/figures/1/view`
      const served = async () => {
        const response = await fetch(route, { headers: { origin: fixture.config.origin } })
        return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) }
      }

      await editor.applied({ kind: 'remove', evidence_ids: [setup.photo.evidence] })
      assert.deepEqual(await sweepFigureRenders(media.pool, store, binding), {
        deleted: 0,
        requeued: 1,
        collected: 0,
      })
      assert.strictEqual(await figureState(), 'removed')
      assert.strictEqual(
        await renderFigureStep(media.pool, store, binding, renderer),
        'idle',
        'nothing renders a removed photo',
      )
      assert.strictEqual(renderer.calls.length, 1)

      await editor.applied({ kind: 'restore', evidence_ids: [setup.photo.evidence] })
      assert.strictEqual(await figureState(), 'preparing')
      const waiting = await served()
      assert.strictEqual(waiting.status, 409)
      assert.match(waiting.bytes.toString('utf8'), /figure_preparing/)

      assert.strictEqual(await renderFigureStep(media.pool, store, binding, renderer), 'rendered')
      assert.strictEqual(await figureState(), 'ready')
      const again = (await figureRender(setup, questionId, 1))!
      assert.deepEqual([again.id, again.state, again.attempts], [first.id, 'ready', 1])
      const view = await served()
      assert.strictEqual(view.status, 200)
      assert.strictEqual(sha256Hex(view.bytes), again.view)

      // The blob released while the photo was removed is referenced again, so a sweep a day
      // later clears its release and keeps the file the restored picture serves.
      const later = () => new Date(Date.now() + 25 * 60 * 60 * 1000)
      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      for (const sha of [again.view!, again.thumb!]) {
        await utimes(join(setup.root, 'blobs', 'objects', sha.slice(0, 2), sha), old, old)
      }
      assert.deepEqual(
        await withClock({ ...systemClock, wallNow: later }, () =>
          sweepFigureRenders(media.pool, store, binding),
        ),
        {
          deleted: 0,
          requeued: 0,
          collected: 0,
        },
      )
      assert.strictEqual((await served()).status, 200)
    })
  })

  test('a sweep skips a batch whose photo is being restored, so the restored photo keeps its picture', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()])))
      assert.strictEqual(
        await renderFigureStep(media.pool, store, binding, fakeRenderer()),
        'rendered',
      )
      const ready = (await figureRender(setup, asked.id!, 1))!
      await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.photo.evidence],
      })

      const swept = await whileBatchEdited(setup, false, () =>
        sweepFigureRenders(media.pool, store, binding),
      )
      assert.deepEqual(swept, { deleted: 0, requeued: 0, collected: 0 }, 'not waited for')
      assert.deepEqual(await figureRender(setup, asked.id!, 1), ready)
      assert.deepEqual(await sweepFigureRenders(media.pool, store, binding), {
        deleted: 0,
        requeued: 0,
        collected: 0,
      })
      assert.deepEqual(await figureRender(setup, asked.id!, 1), ready)
    })
  })

  test('a sweep skips a removed photo’s view another transaction holds, and requeues it once free', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()])))
      assert.strictEqual(
        await renderFigureStep(media.pool, store, binding, fakeRenderer()),
        'rendered',
      )
      const ready = (await figureRender(setup, asked.id!, 1))!
      await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.photo.evidence],
      })
      const holding = await fixture.db.pool.connect()
      try {
        await holding.query('BEGIN')
        await holding.query('SELECT 1 FROM processing_figure_render WHERE id=$1 FOR UPDATE', [
          ready.id,
        ])
        assert.deepEqual(await sweepFigureRenders(media.pool, store, binding), {
          deleted: 0,
          requeued: 0,
          collected: 0,
        })
      } finally {
        await holding.query('ROLLBACK').catch(() => undefined)
        holding.release()
      }
      assert.deepEqual(await figureRender(setup, asked.id!, 1), ready)
      assert.strictEqual((await sweepFigureRenders(media.pool, store, binding)).requeued, 1)
    })
  })

  test('a sweep’s deletion waiting on a blob holds no batch lock, so a media edit commits meanwhile', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [photoFigure()])))
      const preview = await enqueueOne(setup, setup.batchId, {
        recipe: stripRecipe(setup.photo, 4),
        marks: [],
      })
      const renderer = fakeRenderer()
      assert.strictEqual(await renderFigureStep(media.pool, store, binding, renderer), 'rendered')
      assert.strictEqual(await renderFigureStep(media.pool, store, binding, renderer), 'rendered')
      const previewDigest = await fixture.db.pool.query<{ digest: string }>(
        "SELECT encode(preview_digest,'hex') AS digest FROM processing_figure_render WHERE id=$1",
        [preview],
      )
      await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.photo.evidence],
      })

      // A collection holds the removed photo's preview blob, which the deletion must lock.
      const collector = await media.pool.connect()
      let sweeping: Promise<PromiseSettledResult<SweepOutcome>> | undefined
      let editing: Promise<PromiseSettledResult<unknown>> | undefined
      let deadline: ReturnType<typeof timeout<'deadline'>> | undefined
      let edited: PromiseSettledResult<unknown> | 'deadline' | undefined
      try {
        await collector.query('BEGIN')
        await lockBlob(collector, previewDigest.rows[0]!.digest)
        sweeping = outcomeOf(sweepFigureRenders(media.pool, store, binding))
        await untilBlockedBy(setup, await backendPid(collector), 'the sweep’s deletion')
        deadline = timeout(5_000, 'deadline' as const)
        editing = outcomeOf(
          mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
            kind: 'remove',
            evidence_ids: [setup.document.evidence],
          }),
        )
        edited = await Promise.race([editing, deadline.done])
        await collector.query('COMMIT')
      } finally {
        deadline?.cancel()
        await collector.query('ROLLBACK').catch(() => undefined)
        collector.release()
        await editing
        await sweeping
      }
      assert.notStrictEqual(edited, 'deadline', 'the edit waited for the sweep')
      assert.strictEqual((edited as PromiseSettledResult<unknown>).status, 'fulfilled')
      assert.deepEqual(await sweeping, {
        status: 'fulfilled',
        value: { deleted: 1, requeued: 1, collected: 0 },
      })
      assert.strictEqual((await figureRender(setup, asked.id!, 1))!.state, 'queued')
    })
  })

  test('a requeue meeting a collection’s blob lock is left for the next sweep, which records the release', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, pageTwoFigure, media, store, binding } = setup
      await fetched(setup, setup.document, 2)
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [pageTwoFigure()])))
      const stop = consumer(setup, fakeRenderer())
      try {
        for (let tries = 0; tries < 100; tries += 1) {
          if ((await figureRender(setup, asked.id!, 1))?.view) {
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
      } finally {
        await stop()
      }
      const view = (await figureRender(setup, asked.id!, 1))!.view!
      await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.document.evidence],
      })

      // A collection has locked the blob and seen the render still referencing it.
      const collector = await media.pool.connect()
      try {
        await collector.query('BEGIN')
        await lockBlob(collector, view)
        const deferred = await sweepFigureRenders(media.pool, store, binding)
        assert.strictEqual(
          deferred.requeued,
          0,
          'the requeue does not wait for the collection’s lock',
        )
        assert.strictEqual((await figureRender(setup, asked.id!, 1))!.view, view)
        await collector.query('DELETE FROM public.processing_figure_blob_release WHERE digest=$1', [
          Buffer.from(view, 'hex'),
        ])
        await collector.query('COMMIT')
      } finally {
        collector.release()
      }
      assert.strictEqual((await sweepFigureRenders(media.pool, store, binding)).requeued, 1)

      const recorded = () =>
        fixture.db.pool.query('SELECT 1 FROM processing_figure_blob_release WHERE digest=$1', [
          Buffer.from(view, 'hex'),
        ])
      assert.strictEqual((await recorded()).rowCount, 1)

      // Due a day later, but its file was written just now: it waits, still recorded.
      const later = () => new Date(Date.now() + 25 * 60 * 60 * 1000)
      assert.strictEqual(
        (
          await withClock({ ...systemClock, wallNow: later }, () =>
            sweepFigureRenders(media.pool, store, binding),
          )
        ).collected,
        0,
      )
      assert.strictEqual((await recorded()).rowCount, 1)

      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      const file = join(setup.root, 'blobs', 'objects', view.slice(0, 2), view)
      await utimes(file, old, old)
      assert.ok(
        (
          await withClock({ ...systemClock, wallNow: later }, () =>
            sweepFigureRenders(media.pool, store, binding),
          )
        ).collected >= 1,
      )
      assert.strictEqual((await recorded()).rowCount, 0)
      await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  test('collection acts only on the release it selected, and clears one whose file is gone', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, media, store } = setup
      const day = 24 * 60 * 60 * 1000
      const old = new Date(Date.now() - 2 * day)
      const bytes = Buffer.from('a released render')
      const published = await transaction(fixture.db.pool, (client) => store.publish(client, bytes))
      const file = join(
        setup.root,
        'blobs',
        'objects',
        published.digest.slice(0, 2),
        published.digest,
      )
      await utimes(file, old, old)
      const release = async (digest: string, at: Date) => {
        const rows = await fixture.db.pool.query<{ released: string }>(
          `INSERT INTO processing_figure_blob_release(digest, released_at) VALUES($1,$2)
         RETURNING released_at::text AS released`,
          [Buffer.from(digest, 'hex'), at],
        )
        return { digest, released: rows.rows[0]!.released }
      }
      const recorded = async (digest: string) =>
        (
          await fixture.db.pool.query(
            'SELECT 1 FROM processing_figure_blob_release WHERE digest=$1',
            [Buffer.from(digest, 'hex')],
          )
        ).rowCount

      // Two collectors select the same release; the first collects it.
      const selected = await release(published.digest, old)
      assert.strictEqual(await collectReleasedBlob(media.pool, store, selected), true)
      await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })

      // Republished and released again before the second acts on its stale selection.
      await transaction(fixture.db.pool, (client) => store.publish(client, bytes))
      await release(published.digest, new Date())
      assert.strictEqual(await collectReleasedBlob(media.pool, store, selected), false)
      assert.ok((await stat(file)).isFile())
      assert.strictEqual(await recorded(published.digest), 1)

      // A release whose file is already gone is cleared, so it can't hold the queue.
      const absent = createHash('sha256').update('never written').digest('hex')
      assert.strictEqual(
        await collectReleasedBlob(media.pool, store, await release(absent, old)),
        false,
      )
      assert.strictEqual(await recorded(absent), 0)
    })
  })

  test('a sweep meeting a settling render leaves its batch for later, holds up no edit, and requeues both once settled', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, media, store, binding } = setup
      await fetched(setup, setup.photo)
      const first = photoFigure()
      accepted(
        await tools.ask(
          token,
          figureQuestion(lot, [
            first,
            photoFigure({ region: { x: 0, y: 0, width: 100, height: 80 } }),
          ]),
        ),
      )
      // Every render gives the first figure's bytes, so the two renders share their blobs.
      const renderer = fakeRenderer()
      const outputs = new Set<string>()
      const same: RenderView = async (input) => {
        const rendered = await renderer({
          ...input,
          recipe: { ...input.recipe, view: { ...input.recipe.view, region: first.view.region } },
        })
        if (rendered.state === 'ready') {
          outputs.add(sha256Hex(rendered.view.bytes))
          outputs.add(sha256Hex(rendered.thumb.bytes))
        }
        return rendered
      }
      assert.strictEqual(await renderFigureStep(media.pool, store, binding, same), 'rendered')

      // The second render's settlement stops at its first publish until the sweep is waiting.
      let reached!: () => void
      const atPublish = new Promise<void>((resolve) => {
        reached = resolve
      })
      let open!: () => void
      const gate = new Promise<void>((resolve) => {
        open = resolve
      })
      const gated = Object.create(store) as BlobStore
      gated.publish = async (client, bytes) => {
        reached()
        await gate
        return store.publish(client, bytes)
      }
      // Each operation is observed as it starts, so a failure is drained here, never unhandled.
      const settlement = outcomeOf(renderFigureStep(media.pool, gated, binding, same))
      type SweepResult = Awaited<ReturnType<typeof sweepFigureRenders>>
      let sweep: Promise<PromiseSettledResult<SweepResult>> | undefined
      let settled: PromiseSettledResult<string>
      let swept: PromiseSettledResult<SweepResult> | undefined
      try {
        await Promise.race([
          atPublish,
          new Promise((_, reject) => setTimeout(() => reject(new Error('no_publish')), 10_000)),
        ])
        await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
          kind: 'remove',
          evidence_ids: [setup.photo.evidence],
        })
        // The settling render holds its row and the shared blobs' locks, so the sweep skips the
        // one and rolls the batch back at the other, without waiting for either.
        sweep = outcomeOf(sweepFigureRenders(media.pool, store, binding))
        swept = await sweep
        // The sweep holds the batch's media revision lock no longer, so an edit commits at once.
        await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
          kind: 'remove',
          evidence_ids: [setup.document.evidence],
        })
      } finally {
        // Released whatever happened, and both operations settle before the fixture is torn down.
        open()
        settled = await settlement
        swept = await sweep
      }
      assert.ok(swept, 'the sweep started')
      assert.ok(settled.status === 'fulfilled', String((settled as PromiseRejectedResult).reason))
      assert.ok(swept.status === 'fulfilled', String((swept as PromiseRejectedResult).reason))
      assert.strictEqual(settled.value, 'rendered')
      assert.deepEqual([swept.value.deleted, swept.value.requeued], [0, 0])
      const kept = await fixture.db.pool.query('SELECT 1 FROM processing_figure_blob_release')
      assert.strictEqual(kept.rowCount, 0, 'the rolled-back batch released nothing')

      const later = await sweepFigureRenders(media.pool, store, binding)
      assert.deepEqual([later.deleted, later.requeued], [0, 2])
      const left = await fixture.db.pool.query<{ state: string; view: Buffer | null }>(
        'SELECT state, view_digest AS view FROM processing_figure_render',
      )
      assert.deepEqual(
        left.rows.map((row) => [row.state, row.view]),
        [
          ['queued', null],
          ['queued', null],
        ],
        'both wait for the photo to come back',
      )
      assert.strictEqual(outputs.size, 2, 'one view and one thumbnail, shared by both renders')
      const shared = [...outputs].sort()
      const released = await fixture.db.pool.query<{ digest: string }>(
        "SELECT encode(digest,'hex') AS digest FROM processing_figure_blob_release ORDER BY 1",
      )
      assert.deepEqual(
        released.rows.map((row) => row.digest),
        shared,
      )
    })
  })
})
