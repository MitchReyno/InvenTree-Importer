import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { validate, type ProcessingQuestionFigureDto } from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { mediaEditor } from '#test/support/media-removal.ts'
import { fakeRenderer, figureQuestion } from '#test/support/question-figures.ts'
import { seedAuthority } from '#test/support/database.ts'
import { mediaContent } from '#/media/content.service.ts'
import { renderFigureStep } from '#/media/figure-renders/figure-renders.service.ts'
import {
  withFigureSession,
  accepted,
  fetched,
  figureRender,
  findById,
} from '#test/support/figure-session.ts'

useSystemClock()

describe('serving a question’s figures', () => {
  test('the read shows each figure’s state, and the figure route serves it within the session’s scope', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure, pageTwoFigure, media, store, binding } =
        setup
      await fetched(setup, setup.photo)
      await fetched(setup, setup.document, 2)
      const asked = accepted(
        await tools.ask(
          token,
          figureQuestion(lot, [
            photoFigure(),
            photoFigure({ region: { x: 2, y: 2, width: 100, height: 80 } }),
            photoFigure({ region: { x: 3, y: 3, width: 100, height: 80 } }),
            pageTwoFigure(),
          ]),
        ),
      )
      const questionId = asked.id!
      // The second figure's render is held by a live consumer; the third's page can't be rendered.
      const preparing = (await figureRender(setup, questionId, 2))!
      await fixture.db.pool.query(
        'UPDATE processing_figure_render SET lease_owner=$2, lease_expires_at=$3 WHERE id=$1',
        [preparing.id, randomUUID(), new Date(Date.now() + 3_600_000)],
      )
      const renderer = fakeRenderer({
        outcome: (input) => (input.recipe.view.region.x === 3 ? 'malformed' : 'ready'),
      })
      const outcomes = []
      for (let n = 0; n < 4; n += 1) {
        outcomes.push(await renderFigureStep(media.pool, store, binding, renderer))
      }
      assert.deepEqual(outcomes.sort(), ['failed', 'idle', 'rendered', 'rendered'])
      await mediaEditor(fixture.api.pool, fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.document.evidence],
      })

      const read = await fixture.http(`/batches/${setup.batchId}/processing`)
      assert.strictEqual(read.status, 200)
      validate('ProcessingSnapshot', read.value)
      const question = findById(read.value, questionId)
      const figures = question?.figures as ProcessingQuestionFigureDto[]
      assert.deepEqual(
        figures.map((item) => [item.state, item.evidence_label, item.page_width, item.page_height]),
        [
          ['ready', 'IMG_3020', 320, 240],
          ['preparing', 'IMG_3020', 320, 240],
          ['failed', 'IMG_3020', 320, 240],
          ['removed', 'Datasheet', 300, 400],
        ],
      )
      assert.strictEqual(figures[0]!.caption, 'The worn suffix on the label')

      const path = (
        index: number | string,
        size: string,
        batch = setup.batchId,
        job = setup.session.job,
      ) =>
        `/api/v1/batches/${batch}/processing/sessions/${job}/questions/${questionId}/figures/${index}/${size}`
      const get = async (target: string) => {
        const response = await fetch(`${fixture.config.origin}${target}`, {
          headers: { origin: fixture.config.origin },
        })
        return {
          status: response.status,
          type: response.headers.get('content-type'),
          bytes: Buffer.from(await response.arrayBuffer()),
        }
      }
      const ready = (await figureRender(setup, questionId, 1))!
      const view = await get(path(1, 'view'))
      assert.deepEqual([view.status, view.type], [200, 'image/webp'])
      assert.strictEqual(sha256Hex(view.bytes), ready.view)
      const thumb = await get(path(1, 'thumb'))
      assert.deepEqual([thumb.status, thumb.type], [200, 'image/webp'])
      assert.strictEqual(sha256Hex(thumb.bytes), ready.thumb)
      assert.notStrictEqual(ready.view, ready.thumb)

      const errorCode = (response: { bytes: Buffer }) =>
        JSON.parse(response.bytes.toString('utf8')) as { error?: string; code?: string }
      const pending = await get(path(2, 'view'))
      assert.strictEqual(pending.status, 409)
      assert.match(JSON.stringify(errorCode(pending)), /figure_preparing/)
      const broken = await get(path(3, 'thumb'))
      assert.strictEqual(broken.status, 409)
      assert.match(JSON.stringify(errorCode(broken)), /figure_render_failed/)
      assert.strictEqual((await get(path(4, 'view'))).status, 404, 'a removed photo is gone')
      assert.strictEqual((await get(path(5, 'view'))).status, 404, 'no fifth figure')
      assert.strictEqual((await get(path(6, 'view'))).status, 404, 'index out of range')
      assert.strictEqual((await get(path(0, 'view'))).status, 404, 'index out of range')
      assert.strictEqual((await get(path(1, 'full'))).status, 404, 'unknown size')

      const other = await fixture.seedCapture()
      assert.strictEqual((await get(path(1, 'view', other.batch.id))).status, 404, 'another batch')
      assert.strictEqual((await get(path(1, 'view', setup.batchId, randomUUID()))).status, 404)

      // Another account can't read this batch's figures.
      const stranger = await seedAuthority(fixture.db.pool)
      const foreign = mediaContent(
        fixture.api.pool,
        { actorId: stranger.actor, targetId: stranger.target, targetContextId: stranger.context },
        store,
      )
      await expect(
        foreign.questionFigure(
          setup.batchId,
          { jobId: setup.session.job, questionId, index: 1 },
          'view',
        ),
      ).rejects.toMatchObject({ statusCode: 404 })

      // A view whose request is gone keeps no recipe to render from: the read and the route both
      // say it couldn't be made.
      await fixture.db.pool.query('DELETE FROM processing_figure_render WHERE id=$1', [ready.id])
      const reread = await fixture.http(`/batches/${setup.batchId}/processing`)
      const after = findById(reread.value, questionId)?.figures as ProcessingQuestionFigureDto[]
      assert.strictEqual(after[0]!.state, 'failed')
      const unkept = await get(path(1, 'view'))
      assert.strictEqual(unkept.status, 409)
      assert.match(JSON.stringify(errorCode(unkept)), /figure_render_failed/)
    })
  })
})
