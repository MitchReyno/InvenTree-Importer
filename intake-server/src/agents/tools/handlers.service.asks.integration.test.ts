import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import {
  citations,
  inputOf,
  result,
  revisions,
  snapshotOf,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { numberStep, textStep, ask, question, answer } from '#test/support/answered-questions.ts'
import { call, withSessions } from '#test/support/session-questions.ts'
import { toldValues } from '#test/support/value-notices.ts'

useSystemClock()

// A stage's questions: repeats, replacements and earlier sessions' asks.
describe('stage-outputs-asks', () => {
  test('a publishing /7 ask returns a question already asked unless it brings something new', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, images: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const researcher = await running(fixture, research.attemptId)
    const imager = await running(fixture, images.attemptId)
    const questionCount = async () =>
      Number(
        (
          await fixture.db.pool.query<{ count: string }>(
            'SELECT count(*)::text FROM processing_question WHERE batch_id=$1',
            [batchId],
          )
        ).rows[0].count,
      )

    // The lead's facts rely on the crystal's quantity.
    const leadNote = citations((await inputOf(fixture, batch.leadAttempt)).manifest).note
    const leadCount = await result(
      session.propose(await running(fixture, batch.leadAttempt), {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: research.lot.id,
          summary: 'A crystal, counted from the label.',
          sources: [leadNote],
          relies_on: {
            fields: ['quantity'],
            sources: [
              leadNote,
              {
                kind: 'observation_set',
                lot_id: research.lot.id,
                version: research.lot.observation_set_version,
              },
            ],
          },
          quantity: {
            value: '7',
            basis: 'Counted on the tray.',
            confidence: 'medium',
            sources: [{ kind: 'note', note_id: leadNote.note_id }],
          },
        },
      }),
    )
    assert.strictEqual(leadCount.ok, true, JSON.stringify(leadCount))

    // Research asks about the crystal's quantity, and the operator answers.
    const question = syntheticQuestion(research.lot.id)
    const first = await result(session.ask(researcher, question))
    assert(first.ok === true, JSON.stringify(first))
    assert(first.id)
    const { digest } = await inputOf(fixture, research.attemptId)
    const answered = await fixture.http(`/batches/${batchId}/questions/${first.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: research.attemptId,
      input_sha256: digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '12', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'bag' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    // The operator's quantity takes precedence over the lead's and leaves its facts current, so the
    // lead is told of the value alone.
    assert.deepEqual(await toldValues(batch, batch.leadJob), [['quantity: 7 -> 12 (answer)']])
    assert.lengthOf(await revisions(fixture, batch.leadJob), 1)
    const asked = await questionCount()

    // Images asks the same: it gets the answered question and its answer, and nothing is stored.
    const repeat = await result(session.ask(imager, question))
    assert.strictEqual(repeat.ok, true, JSON.stringify(repeat))
    assert.strictEqual(repeat.id, first.id)
    const existing = repeat.existing_question as {
      question: { question_id: string; state: string }
      answer: { steps: { step_id: string; value: string }[] }
    }
    assert.strictEqual(existing.question.state, 'answered')
    assert.deepEqual(
      existing.answer.steps.map((step) => [step.step_id, step.value]),
      [
        ['left', '12 · counted'],
        ['packing', 'Loose in a bag'],
      ],
    )
    assert.strictEqual(await questionCount(), asked)

    // A conflict the earlier question didn't name asks again; evidence alone no longer does.
    const photo = (await inputOf(fixture, images.attemptId)).manifest
    const version = (await snapshotOf(fixture, batchId)).evidence_observations![0]
    const evidence = await fixture.db.pool.query<{ evidence_id: string }>(
      'SELECT evidence_id FROM media_version WHERE id=$1',
      [version.evidence_version_id],
    )
    assert.ok(photo.media.manifest.includes(version.evidence_version_id))
    const newEvidence = [
      { evidence_id: evidence.rows[0].evidence_id, version_id: version.evidence_version_id },
    ]
    // The operator has given the quantity, so new evidence alone asks it twice.
    const withEvidence = await result(
      session.ask(imager, { ...question, new_evidence: newEvidence }),
    )
    assert.strictEqual(withEvidence.error, 'validation_failed', JSON.stringify(withEvidence))
    assert.deepEqual(
      withEvidence.issues?.map((issue: { rule: string }) => issue.rule),
      ['asked_twice'],
    )
    const withConflict = await result(
      session.ask(imager, { ...question, conflict: 'Label count against the reel weight' }),
    )
    assert.strictEqual(withConflict.existing_question, undefined)
    assert.strictEqual(await questionCount(), asked + 1)
    // The conflict that let it be asked again is shown to the operator with the question.
    const shownTo = await fixture.db.pool.query<{ spec: { reason: string } }>(
      "SELECT convert_from(spec_bytes,'UTF8')::jsonb AS spec FROM processing_question WHERE id=$1",
      [withConflict.id],
    )
    assert.ok(
      shownTo.rows[0].spec.reason.endsWith('\nConflict: Label count against the reel weight'),
      shownTo.rows[0].spec.reason,
    )
    // Evidence the session may not fetch is refused.
    const unknown = await result(
      session.ask(imager, {
        ...question,
        new_evidence: [{ evidence_id: randomUUID(), version_id: randomUUID() }],
      }),
    )
    assert.strictEqual(unknown.error, 'validation_failed')

    // A replacing ask with no new evidence is stored, and the open question it replaces closes.
    const ledResearch = await stageJob(batch, 'led 0603 red', 'research')
    const ledSession = await running(fixture, ledResearch.attemptId)
    const ledQuestion = syntheticQuestion(ledResearch.lot.id)
    const open = await result(session.ask(ledSession, ledQuestion))
    assert.strictEqual((await result(session.ask(ledSession, ledQuestion))).id, open.id)
    // Another overlapping question, which would cover the replacing ask, doesn't swallow it. Its
    // figure of evidence the open question didn't show is new evidence, so it is stored.
    const ledImages = await stageJob(batch, 'led 0603 red', 'images')
    const ledImager = await running(fixture, ledImages.attemptId)
    const fetched = await result(
      session.fetch_evidence(ledImager, {
        evidence_id: evidence.rows[0].evidence_id,
        version_id: version.evidence_version_id,
      }),
    )
    const reelFigure = [
      {
        source: {
          kind: 'evidence_page',
          evidence_id: evidence.rows[0].evidence_id,
          version_id: version.evidence_version_id,
          page: 1,
        },
        view: {
          region: { x: 0, y: 0, width: 384, height: 256 },
          quarter_turns: 0,
          straighten_millidegrees: 0,
        },
        caption: 'The reel',
        why: 'Count from it.',
      },
    ]
    // A figure waits for the release of its fetched view, not only the fetch.
    const unreleased = await result(session.ask(ledImager, { ...ledQuestion, figures: reelFigure }))
    assert.strictEqual(unreleased.error, 'source_not_delivered', JSON.stringify(unreleased))
    await recordPhotoRelease(fixture.runner.pool, ledImages.attemptId, String(fetched.view_seq))
    const overlapping = await result(
      session.ask(ledImager, { ...ledQuestion, figures: reelFigure }),
    )
    assert.strictEqual(overlapping.ok, true, JSON.stringify(overlapping))
    assert.strictEqual(overlapping.existing_question, undefined)
    assert.notStrictEqual(overlapping.id, open.id)
    const replacing = await result(session.ask(ledSession, { ...ledQuestion, replaces: open.id }))
    assert.strictEqual(replacing.ok, true, JSON.stringify(replacing))
    assert.notStrictEqual(replacing.id, open.id)
    const closed = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_question WHERE id=$1',
      [open.id],
    )
    assert.strictEqual(closed.rows[0].state, 'superseded')

    // A preview beside the open question follows the preview rules: it queues its renders and
    // stores nothing, rather than returning the open question.
    const before = await questionCount()
    const preview = await result(
      session.ask(ledImager, {
        ...ledQuestion,
        preview: true,
        figures: [
          {
            source: {
              kind: 'evidence_page',
              evidence_id: evidence.rows[0].evidence_id,
              version_id: version.evidence_version_id,
              page: 1,
            },
            view: {
              region: { x: 0, y: 0, width: 384, height: 256 },
              quarter_turns: 0,
              straighten_millidegrees: 0,
            },
            caption: 'The reel',
            why: 'Count from it.',
          },
        ],
      }),
    )
    assert.strictEqual(preview.existing_question, undefined)
    // With no renderer in this test and no wait, the preview rules answer that it isn't ready.
    assert.strictEqual(preview.error, 'preview_not_ready')
    const renders = await fixture.db.pool.query(
      "SELECT 1 FROM processing_figure_render WHERE batch_id=$1 AND purpose='preview'",
      [batchId],
    )
    assert.ok(renders.rowCount)
    assert.strictEqual(await questionCount(), before)
    const published = await result(session.ask(ledImager, ledQuestion))
    assert.strictEqual(published.id, replacing.id)
    // A figure of evidence an earlier question already showed brings nothing new.
    const sameFigure = await result(session.ask(ledImager, { ...ledQuestion, figures: reelFigure }))
    assert.strictEqual(sameFigure.existing_question?.question.question_id, overlapping.id)
  })

  test('an earlier session’s ask is never checked for repeats', async (t) => {
    const batch = await formedBatch(t)
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const question = syntheticQuestion(research.lot.id)
    const first = await result(
      session.ask(await running(batch.fixture, research.attemptId), question),
    )
    const second = await result(
      session.ask(await running(batch.fixture, images.attemptId), question),
    )
    assert.strictEqual(second.ok, true, JSON.stringify(second))
    assert.notStrictEqual(second.id, first.id)
  })

  test('a /7 ask may replace only its own open question, and its conflict must be storable', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const question = syntheticQuestion(research.lot.id)
    const first = await result(session.ask(await running(fixture, research.attemptId), question))
    assert(first.ok === true, JSON.stringify(first))
    // A Start fresh or restart's new attempt supersedes the open question; it can't be replaced.
    const { manifest } = await inputOf(fixture, research.attemptId)
    const next = await requeueLot(
      fixture,
      batchId,
      research.lot.id,
      'research',
      { outcome: null, mode: { stage: 'research', mode: 'full' } },
      [...manifest.pinned_proposal_ids],
    )
    const fresh = await running(fixture, next)
    const replacing = await result(session.ask(fresh, { ...question, replaces: first.id }))
    assert.strictEqual(replacing.error, 'validation_failed')
    assert.deepEqual(
      (replacing.issues ?? []).map((issue) => issue.path),
      ['/replaces'],
    )
    const blank = await result(session.ask(fresh, { ...question, conflict: ' ' }))
    assert.strictEqual(blank.error, 'validation_failed')
    const unstorable = await result(
      session.ask(fresh, { ...question, conflict: 'label\u0000weight' }),
    )
    assert.strictEqual(unstorable.error, 'validation_failed')
    assert.deepEqual(
      (unstorable.issues ?? []).map((issue) => issue.path),
      ['/conflict'],
    )
    // The lead asks about two lots; a question about one can't replace the other's.
    const lead = await running(fixture, batch.leadAttempt)
    const led = await batch.lot('led 0603 red')
    const aboutCrystal = await result(session.ask(lead, syntheticQuestion(research.lot.id)))
    assert.strictEqual(aboutCrystal.ok, true, JSON.stringify(aboutCrystal))
    const acrossLots = await result(
      session.ask(lead, { ...syntheticQuestion(led.id), replaces: aboutCrystal.id }),
    )
    assert.strictEqual(acrossLots.error, 'validation_failed', JSON.stringify(acrossLots))
    assert.match(String(acrossLots.message), /another lot/)
    const sameLot = await result(
      session.ask(lead, { ...syntheticQuestion(research.lot.id), replaces: aboutCrystal.id }),
    )
    assert.strictEqual(sameLot.ok, true, JSON.stringify(sameLot))
  })

  describe('replacing an open question', () => {
    test('an ask may name the open question it replaces, and naming another is correctable', async () => {
      await withSessions(async ({ fixture, capture, url, a, b }) => {
        const first = await call(url, a.token, 'ask', ask(capture.packetA.id, [numberStep]))
        const second = await call(
          url,
          a.token,
          'ask',
          ask(capture.packetA.id, [numberStep], { replaces: first.id }),
        )
        assert.strictEqual(second.ok, true, JSON.stringify(second))
        const replaced = await question(fixture, capture.batch.id, first.id!)
        assert.strictEqual(replaced.state, 'superseded')
        assert.strictEqual(replaced.replaced_by, second.id)
        assert.strictEqual(replaced.revision, '2')
        assert.strictEqual((await question(fixture, capture.batch.id, second.id!)).state, 'open')

        const other = await call(url, b.token, 'ask', ask(capture.packetB.id, [textStep]))
        await answer(fixture, capture, a, second.id!, {
          schema_version: 'bench-intake-answer/2',
          steps: [{ step_id: 'count', value: { kind: 'number', value: '12', basis: 'counted' } }],
        })
        const refusals = [
          ['another session', other.id],
          ['answered', second.id],
          ['already replaced', first.id],
          ['unknown', randomUUID()],
        ] as const
        for (const [label, replaces] of refusals) {
          const refused = await call(
            url,
            a.token,
            'ask',
            ask(capture.packetA.id, [numberStep], { replaces }),
          )
          assert.strictEqual(refused.ok, false, label)
          assert.strictEqual(refused.error, 'validation_failed', label)
          assert.deepEqual(
            refused.issues?.map((issue) => issue.path),
            ['/replaces'],
            label,
          )
        }
        const counts = await fixture.db.pool.query<{ count: string }>(
          'SELECT count(*)::text FROM processing_question WHERE job_id=$1',
          [a.job],
        )
        assert.strictEqual(counts.rows[0].count, '2')
      })
    })
  })
})
