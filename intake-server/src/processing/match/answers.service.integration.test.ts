import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type { BatchAttentionDto, CaptureSnapshotDto } from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { approveContribution } from '#test/support/contribution-approval.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import {
  RES_0144,
  matchFixture,
  operatorLots,
  stageJobs,
  answer,
} from '#test/support/match-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

describe('answering a Match question', () => {
  test('an exact match holds the lot, and add stock binds only that lot to the existing Part', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    const { capture, part, a, b } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['question', 'question'])
    let match = await matchOf(fixture, capture.batch.id)
    const lotA = match.lots.find((lot) => lot.lot_id === a.id)!
    assert.strictEqual(lotA.verdict, 'exact')
    assert.deepEqual(lotA.waits, ['research', 'images'])
    const candidate = lotA.candidates[0]
    assert.strictEqual(candidate.kind, 'part')
    if (candidate.kind === 'part') {
      assert.strictEqual(candidate.part.ipn, 'RES-0144')
      assert.deepEqual(
        candidate.matched_by.map((item) => item.reason),
        ['mpn_and_manufacturer'],
      )
      // It has an image and a manufacturer Part; the datasheet and the inherited parameter are missing.
      assert.deepEqual(
        candidate.missing.map((missing) =>
          missing.kind === 'parameter' ? `parameter:${missing.template}` : missing.kind,
        ),
        ['datasheet', 'parameter:202'],
      )
      assert.strictEqual(candidate.parameters_known, true)
    }
    const question = openQuestion(match, a.id)!
    assert.strictEqual(question.kind, 'candidates')
    assert.deepEqual(
      question.steps[0].answer.kind === 'choice'
        ? question.steps[0].answer.options.map((option) => option.id)
        : [],
      ['add_stock_1', 'fill_gaps_1', 'new_part', 'already_imported'],
    )
    // Needs you lists both questions, before any lot job exists.
    const attention = (await fixture.http(`/batches/${capture.batch.id}/attention`))
      .value as BatchAttentionDto
    if (attention.items) {
      assert.strictEqual(attention.items.filter((item) => item.key.startsWith('match:')).length, 2)
    }
    assert.deepEqual(await stageJobs(fixture, a.id), [])

    const reads = (await fake.records()).length
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    // The decision reads nothing more from InvenTree.
    assert.strictEqual((await fake.records()).length, reads)
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const lotAfter = snapshot.lots.find((lot) => lot.id === a.id)!
    const peer = snapshot.lots.find((lot) => lot.id === b.id)!
    assert.strictEqual(peer.part_subject_id, part.id)
    const target = snapshot.parts.find((item) => item.id === lotAfter.part_subject_id)!
    assert.notStrictEqual(target.id, part.id)
    assert.strictEqual(target.choice.mode, 'set')
    const observation = snapshot.observations.find(
      (item) => target.choice.mode === 'set' && item.id === target.choice.value.observation_id,
    )!
    assert.deepEqual(
      [observation.model, observation.pk, observation.target_context_id],
      ['part', '144', fixture.config.targetContextId],
    )
    // Add stock skips Research; Images takes stock photos only, the Part having an image.
    match = await matchOf(fixture, capture.batch.id)
    const decided = match.lots.find((lot) => lot.lot_id === a.id)!
    assert.strictEqual(decided.state, 'decided')
    assert.deepEqual(decided.outcome?.research, { stage: 'research', mode: 'skipped' })
    assert.deepEqual(decided.outcome?.images, { stage: 'images', mode: 'stock', part_image: false })
    assert.deepEqual(decided.target, { part_pk: '144', name: '10k resistor 0603' })
    assert.deepEqual(
      (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
      [['images', 'stock']],
    )
    assert.deepEqual(await stageJobs(fixture, b.id), [])

    // The same question can't be answered twice.
    const again = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(again.status, 409)
    assert.strictEqual((again.value as { code: string }).code, 'stale_question')

    // Check again with the same result keeps the decision and its revision; Images isn't requeued.
    const images = (await stageJobs(fixture, a.id))[0].attemptId
    const checked = await fixture.http(`/batches/${capture.batch.id}/match/checks`, {
      lot_ids: [a.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.strictEqual(
      (await matchOf(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state,
      'searching',
    )
    assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
    const kept = (await matchOf(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!
    assert.strictEqual(kept.outcome?.revision, decided.outcome?.revision)
    assert.strictEqual((await stageJobs(fixture, a.id))[0].attemptId, images)

    // Decide again as a new Part: A moves to a draft of its own; the shared draft keeps B.
    const reopened = await fixture.http(
      `/batches/${capture.batch.id}/match/lots/${a.id}/question`,
      {},
    )
    assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.value))
    const reasked = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    const renewed = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${reasked.id}/answers`,
      answer(reasked, 'new_part'),
    )
    assert.strictEqual(renewed.status, 200, JSON.stringify(renewed.value))
    const moved = (await fixture.http(`/batches/${capture.batch.id}`)).value as CaptureSnapshotDto
    const ownDraft = moved.parts.find(
      (item) => item.id === moved.lots.find((lot) => lot.id === a.id)!.part_subject_id,
    )!
    assert.notStrictEqual(ownDraft.id, part.id)
    assert.notStrictEqual(ownDraft.id, target.id)
    assert.strictEqual(ownDraft.choice.mode, 'unset')
    assert.strictEqual(moved.lots.find((lot) => lot.id === b.id)!.part_subject_id, part.id)
    assert.deepEqual(
      (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
      [
        ['images', 'full'],
        ['research', 'full'],
      ],
    )
  })

  test('two lots answered as one batch share the existing Part subject', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const match = await matchOf(fixture, capture.batch.id)
    const questions = [openQuestion(match, a.id)!, openQuestion(match, b.id)!]
    const answered = await fixture.http(`/batches/${capture.batch.id}/match/answers`, {
      answers: questions.map((question) => ({
        question_id: question.id,
        expected_question_revision: question.revision,
        option_id: 'add_stock_1',
      })),
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const subjects = new Set(
      snapshot.lots
        .filter((lot) => [a.id, b.id].includes(lot.id))
        .map((lot) => lot.part_subject_id),
    )
    assert.strictEqual(subjects.size, 1)
    assert.strictEqual(snapshot.observations.filter((item) => item.model === 'part').length, 1)
  })

  test('an approved original contribution is a hit that offers only already imported, whatever its stock', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    // A's stock was created and later deleted; B was approved by another operator.
    const run = await approveContribution(fixture.db.pool, fixture.config.targetId, a.id, {
      actorId: fixture.config.actorId,
      contextId: fixture.config.targetContextId,
      stockPk: '7999',
    })
    await approveContribution(fixture.db.pool, fixture.config.targetId, b.id, {
      actorId: randomUUID(),
      contextId: fixture.config.targetContextId,
    })
    await settleMatch(fixture, reader)
    const match = await matchOf(fixture, capture.batch.id)
    const hitA = openQuestion(match, a.id)!
    assert.strictEqual(hitA.kind, 'contribution')
    assert.deepEqual(hitA.contribution, {
      readable: true,
      run_id: run,
      batch_id: capture.batch.id,
      stock: 'deleted',
    })
    // The hit decides: no identity candidates are searched for it.
    assert.deepEqual(hitA.candidates, [])
    assert.deepEqual(
      hitA.steps[0].answer.kind === 'choice'
        ? hitA.steps[0].answer.options.map((option) => option.id)
        : [],
      ['already_imported', 'keep_held'],
    )
    const hitB = openQuestion(match, b.id)!
    assert.deepEqual(hitB.contribution, { readable: false })
    assert.strictEqual(JSON.stringify(hitB).includes('run_id'), false)
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${hitA.id}/answers`,
      answer(hitA, 'already_imported'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const decided = (await matchOf(fixture, capture.batch.id)).lots.find(
      (lot) => lot.lot_id === a.id,
    )!
    assert.deepEqual(decided.outcome?.basis, { kind: 'decision', decision: 'already_imported' })
    assert.strictEqual(decided.outcome?.research.mode, 'skipped')
    assert.strictEqual(decided.outcome?.images.mode, 'skipped')
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    // Recorded on the decision, not as a Capture exclusion.
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    assert.strictEqual(snapshot.lots.find((lot) => lot.id === a.id)!.excluded, undefined)
  })

  test('a question asked of an Examine identity since made stale waits for the next identity', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const fake = await inventoryFake(fixture.db.pool)
    testCleanup(t).after(() => fake.close())
    await fake.seedMatch(RES_0144)
    const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
    const transport = inventoryTransport({
      kind: 'protected-read-only',
      origin: fake.origin,
      ...binding,
      protectedOrigins: [fake.origin],
      credential: 'fake-only',
    })
    const reader = matchReader({
      matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
      read: (operation) => transport.read(binding, operation),
      targetContextId: fixture.config.targetContextId,
    })
    const crystal = await batch.lot('16 mhz crystal')
    const [identity] = await batch.identities(crystal.id)
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    // Examine names the MPN and maker, which InvenTree holds as RES-0144.
    const [read] = value.rows[0].value.candidates as { sources: unknown[] }[]
    const withMpn = {
      ...value.rows[0].value,
      candidates: [{ mpn: MPN, manufacturer: 'Yageo', confidence: 'high', sources: read.sources }],
    }
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(fixture, batch.leadAttempt))
      const published = await call(lead, 'propose', { proposal: withMpn })
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    })
    await settleMatch(fixture, reader)
    const question = openQuestion(await matchOf(fixture, batchId), crystal.id)!
    assert.strictEqual(question.kind, 'candidates')
    // Capture moves on under the identity (as a regroup does): it is stale before any republish.
    const [current] = (await batch.identities(crystal.id)).filter((row) => row.stale === null)
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'lot_regrouped')",
      [current.id],
    )
    const refused = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual((refused.value as { code: string }).code, 'match_waiting')
    const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    assert.strictEqual(
      snapshot.parts.some((part) => part.choice.mode === 'set'),
      false,
    )
  })

  test('New Part gives a lot moved off every Part a draft of its own', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const first = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    const added = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${first.id}/answers`,
      answer(first, 'add_stock_1'),
    )
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    // Review's Move lots with no destination leaves the lot on no Part.
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=NULL WHERE id=$1', [a.id])
    await settleMatch(fixture, reader)
    const again = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    const renewed = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${again.id}/answers`,
      answer(again, 'new_part'),
    )
    assert.strictEqual(renewed.status, 200, JSON.stringify(renewed.value))
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const own = snapshot.lots.find((lot) => lot.id === a.id)!.part_subject_id
    assert.ok(own)
    assert.strictEqual(snapshot.parts.find((part) => part.id === own)!.choice.mode, 'unset')
    assert.deepEqual(
      (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
      [
        ['images', 'full'],
        ['research', 'full'],
      ],
    )
  })

  test('a question asked for other identifiers is asked anew, and an answer from it is stale', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, part, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const asked = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    // The operator confirms the MPN spelled another way: the same Part matches, but the lot's
    // identifiers and keys are new.
    const spec = (await fixture.http(`/batches/${capture.batch.id}`)).value as CaptureSnapshotDto
    const choice = spec.parts.find((item) => item.id === part.id)!.choice
    assert.strictEqual(choice.mode, 'create')
    if (choice.mode === 'create') {
      await capture.edit({
        kind: 'part',
        id: part.id,
        choice: {
          mode: 'create',
          spec: {
            ...choice.spec,
            manufacturer: { ...choice.spec.manufacturer!, mpn: MPN.toLowerCase() },
          },
        },
      })
    }
    await settleMatch(fixture, reader)
    const now = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    assert.notStrictEqual(now.id, asked.id)
    const stale = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${asked.id}/answers`,
      answer(asked, 'add_stock_1'),
    )
    assert.strictEqual((stale.value as { code: string }).code, 'stale_question')
  })
})
