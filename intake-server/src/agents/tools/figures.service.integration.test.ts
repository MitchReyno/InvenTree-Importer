import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mediaEditor } from '#test/support/media-removal.ts'
import {
  figure,
  figureQuestion,
  processingChanged,
  storedFigures,
} from '#test/support/question-figures.ts'
import { nextSessionAttempt } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import {
  withFigureSession,
  refusal,
  accepted,
  fetched,
  renderRows,
} from '#test/support/figure-session.ts'

useSystemClock()

describe('the figures an ask may show', () => {
  /** A proposal about the lot citing one media version. */
  function citing(lot: string, source: Record<string, string>) {
    return {
      proposal: {
        schema_version: 'research/1',
        subject_id: lot,
        summary: 'A resistor from the datasheet page',
        sources: [source],
        relies_on: { fields: ['identity'], sources: [source] },
      },
    }
  }

  test('figure refusals name the figure and the field, and store nothing', async () => {
    await withFigureSession(async (setup) => {
      const { tools, token, lot, photoFigure, pageTwoFigure } = setup
      const ask = (figures: unknown[]) => tools.ask(token, figureQuestion(lot, figures))

      // A manifest version the session never fetched gives no picture.
      const unfetched = refusal(await ask([photoFigure()]))
      assert.strictEqual(unfetched.error, 'source_not_delivered')
      assert.strictEqual(unfetched.issues?.[0]?.path, '/figures/0/source/version_id')

      await fetched(setup, setup.photo)
      await fetched(setup, setup.document, 2)
      const cases: { name: string; bad: unknown; error: string; path: string }[] = [
        {
          name: 'a version never delivered',
          bad: figure({
            evidence_id: setup.never.evidence,
            version_id: setup.never.version,
            page: 1,
            region: { x: 0, y: 0, width: 50, height: 40 },
          }),
          error: 'source_not_delivered',
          path: '/figures/1/source/version_id',
        },
        {
          name: 'a version named with another evidence item',
          bad: pageTwoFigure({ evidence_id: setup.photo.evidence }),
          error: 'source_not_delivered',
          path: '/figures/1/source',
        },
        {
          name: 'a page the document does not have',
          bad: pageTwoFigure({ page: 3 }),
          error: 'validation_failed',
          path: '/figures/1/source/page',
        },
        {
          name: 'a region outside the page',
          bad: pageTwoFigure({ region: { x: 200, y: 0, width: 150, height: 100 } }),
          error: 'validation_failed',
          path: '/figures/1/view/region',
        },
        {
          name: 'a mark outside the picture',
          bad: {
            ...pageTwoFigure(),
            marks: [{ kind: 'box', geometry: { x: 8000, y: 1000, width: 4000, height: 2000 } }],
          },
          error: 'validation_failed',
          path: '/figures/1/marks/0/geometry',
        },
      ]
      for (const item of cases) {
        const refused = refusal(await ask([photoFigure(), item.bad]))
        assert.strictEqual(refused.error, item.error, item.name)
        assert.strictEqual(refused.issues?.[0]?.path, item.path, item.name)
        assert.match(refused.message, /^Figure 2: /, item.name)
      }

      const six = refusal(
        await ask(Array.from({ length: 6 }, (_, n) => photoFigure({ label: `Mark ${n}` }))),
      )
      assert.strictEqual(six.error, 'validation_failed')
      assert.ok(
        six.issues?.some((issue) => issue.path === '/figures'),
        JSON.stringify(six.issues),
      )
      const nine = refusal(
        await ask([
          photoFigure(),
          {
            ...pageTwoFigure(),
            marks: Array.from({ length: 9 }, (_, n) => ({
              kind: 'label',
              at: { x: 1000, y: n * 1000 },
              label: `Pin ${n + 1}`,
            })),
          },
        ]),
      )
      assert.strictEqual(nine.error, 'validation_failed')
      assert.ok(
        nine.issues?.some((issue) => issue.path === '/figures/1/marks'),
        JSON.stringify(nine.issues),
      )

      assert.deepEqual(await storedFigures(setup.fixture, setup.session.job, setup.batchId), {
        questions: 0,
        figures: 0,
        views: 0,
        previews: 0,
        outbox: 0,
      })

      // A removed photo gives no picture, though the session was given it.
      await mediaEditor(setup.fixture.api.pool, setup.fixture.config, setup.batchId).applied({
        kind: 'remove',
        evidence_ids: [setup.photo.evidence],
      })
      const removed = refusal(await ask([pageTwoFigure(), photoFigure()]))
      assert.strictEqual(removed.error, 'media_evidence_removed')
      assert.strictEqual(removed.issues?.[0]?.path, '/figures/1/source')

      // The same session's valid figure is still accepted, so the refusals were each figure's own.
      accepted(await ask([pageTwoFigure()]))
      const stored = await storedFigures(setup.fixture, setup.session.job, setup.batchId)
      assert.deepEqual([stored.questions, stored.figures, stored.views], [1, 1, 1])
    })
  })

  test('direct delivery: only the fetched page of a document is figured, and a proposal still cites the version', async () => {
    await withFigureSession(async (setup) => {
      const { tools, token, lot, pageTwoFigure } = setup
      const sent = await fetched(setup, setup.document, 2)
      assert.strictEqual(sent.delivered?.page, 2)

      const otherPage = refusal(
        await tools.ask(
          token,
          figureQuestion(lot, [
            pageTwoFigure(),
            pageTwoFigure({ page: 1, region: { x: 0, y: 0, width: 200, height: 150 } }),
          ]),
        ),
      )
      assert.strictEqual(otherPage.error, 'source_not_delivered')
      assert.strictEqual(otherPage.issues?.[0]?.path, '/figures/1/source/page')

      accepted(await tools.propose(token, citing(lot, setup.document.source)))
      const asked = accepted(await tools.ask(token, figureQuestion(lot, [pageTwoFigure()])))
      assert.ok(asked.id)
    })
  })

  test('a page an earlier attempt of the job was given is not this conversation’s to show', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, capture, tools, lot, pageTwoFigure } = setup
      // The job's next attempt is a new conversation; the old one saw page 2.
      await fetched(setup, setup.document, 2)
      await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
        setup.session.attempt,
      ])
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
        [setup.session.attempt],
      )
      const profile = { id: 'synthetic-session/1' } as const
      const next = await nextSessionAttempt(
        fixture,
        capture,
        setup.session,
        capture.packetA,
        2,
        profile,
      )
      const token = await transaction(fixture.runner.pool, (client) =>
        issueSessionCapability(client, next.attempt),
      )

      // Page 1 of the document is this attempt's own; page 2 is still only the earlier one's.
      const current = { ...setup, token, session: { ...setup.session, attempt: next.attempt } }
      await fetched(current, setup.document, 1)
      const unseen = refusal(await tools.ask(token, figureQuestion(lot, [pageTwoFigure()])))
      assert.strictEqual(unseen.error, 'source_not_delivered')
      assert.strictEqual(unseen.issues?.[0]?.path, '/figures/0/source/page')

      // This attempt fetching the page itself, in this turn or a resumed one, lets it show it.
      await fetched(current, setup.document, 2)
      accepted(await tools.ask(token, figureQuestion(lot, [pageTwoFigure()])))
    })
  })

  test('a valid ask stores its question, figures and view renders in one transaction, including a version announced after the manifest', async () => {
    await withFigureSession(async (setup) => {
      const { fixture, tools, token, lot, photoFigure } = setup
      await fetched(setup, setup.photo)
      await fixture.db.pool.query(
        "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key) VALUES($1,$2,1,'evidence',$3,$4)",
        [
          randomUUID(),
          setup.session.job,
          { evidence_id: setup.noticed.evidence, version_id: setup.noticed.version },
          setup.noticed.version,
        ],
      )
      const noticedFigure = figure({
        evidence_id: setup.noticed.evidence,
        version_id: setup.noticed.version,
        page: 1,
        region: { x: 10, y: 20, width: 120, height: 90 },
        quarterTurns: 3,
      })
      // Announced but not yet fetched, the version gives no picture.
      assert.strictEqual(
        refusal(await tools.ask(token, figureQuestion(lot, [photoFigure(), noticedFigure])))
          .issues?.[0]?.path,
        '/figures/1/source/version_id',
      )
      await fetched(setup, setup.noticed)
      const before = await processingChanged(fixture, setup.batchId)

      const asked = accepted(
        await tools.ask(token, figureQuestion(lot, [photoFigure(), noticedFigure])),
      )

      const question = await fixture.db.pool.query<{ xmin: string }>(
        'SELECT xmin::text FROM processing_question WHERE id=$1',
        [asked.id],
      )
      const figures = await fixture.db.pool.query<{
        figure_index: number
        version_id: string
        page: number
        recipe_digest: Buffer
        xmin: string
      }>(
        `SELECT figure_index, version_id, page, recipe_digest, xmin::text
       FROM processing_question_figure WHERE question_id=$1 ORDER BY figure_index`,
        [asked.id],
      )
      const views = await renderRows(setup, 'view')
      assert.deepEqual(
        figures.rows.map((row) => [row.figure_index, row.version_id, row.page]),
        [
          [1, setup.photo.version, 1],
          [2, setup.noticed.version, 1],
        ],
      )
      assert.deepEqual(
        views.map((row) => row.state),
        ['queued', 'queued'],
      )
      assert.deepEqual(
        new Set(views.map((row) => row.recipe_digest.toString('hex'))),
        new Set(figures.rows.map((row) => row.recipe_digest.toString('hex'))),
      )
      const transactions = new Set([
        question.rows[0]!.xmin,
        ...figures.rows.map((row) => row.xmin),
        ...views.map((row) => row.xmin),
      ])
      assert.strictEqual(transactions.size, 1, 'question, figures and renders commit together')
      assert.strictEqual(await processingChanged(fixture, setup.batchId), before + 1)

      // The stored recipe names the page and its preview size.
      const recipe = await fixture.db.pool.query<{ recipe: string }>(
        `SELECT convert_from(r.recipe_bytes,'UTF8') AS recipe FROM processing_figure_render r
       JOIN processing_question_figure f ON f.recipe_digest=r.recipe_digest
       WHERE f.question_id=$1 AND f.figure_index=2`,
        [asked.id],
      )
      assert.deepEqual(JSON.parse(recipe.rows[0]!.recipe), {
        version: 'bench-intake-view/1',
        source_version_id: setup.noticed.version,
        source_digest: setup.noticed.source.sha256,
        page: 1,
        page_width: 240,
        page_height: 180,
        view: {
          region: { x: 10, y: 20, width: 120, height: 90 },
          quarter_turns: 3,
          straighten_millidegrees: 0,
        },
      })
      assert.deepEqual(await storedFigures(fixture, setup.session.job, setup.batchId), {
        questions: 1,
        figures: 2,
        views: 2,
        previews: 0,
        outbox: 1,
      })
    })
  })
})
