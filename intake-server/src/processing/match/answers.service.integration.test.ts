import { ownedResources } from '@invimport/test-kit/owned'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type { BatchAttentionDto, CaptureSnapshotDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { transaction } from '#/db/database.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { approveContribution } from '#test/support/contribution-approval.ts'
import { settleMatch } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { citations, inputOf, researchOutput } from '#test/support/stage-outputs.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  MPN,
  RES_0144,
  matchFixture,
  observe,
  operatorLots,
  readMatch,
  stageJobs,
  answer,
  openQuestion,
} from '#test/support/match-lots.ts'

useSystemClock()

describe('answering a Match question', () => {
  test('an exact match holds the lot, and add stock binds only that lot to the existing Part', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    const { capture, part, a, b } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['question', 'question'])
    let match = await readMatch(fixture, capture.batch.id)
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
    match = await readMatch(fixture, capture.batch.id)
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
      (await readMatch(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state,
      'searching',
    )
    assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
    const kept = (await readMatch(fixture, capture.batch.id)).lots.find(
      (lot) => lot.lot_id === a.id,
    )!
    assert.strictEqual(kept.outcome?.revision, decided.outcome?.revision)
    assert.strictEqual((await stageJobs(fixture, a.id))[0].attemptId, images)

    // Decide again as a new Part: A moves to a draft of its own; the shared draft keeps B.
    const reopened = await fixture.http(
      `/batches/${capture.batch.id}/match/lots/${a.id}/question`,
      {},
    )
    assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.value))
    const reasked = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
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
    const match = await readMatch(fixture, capture.batch.id)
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
    const match = await readMatch(fixture, capture.batch.id)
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
    const decided = (await readMatch(fixture, capture.batch.id)).lots.find(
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

  test('a host session filling only parameters is told a datasheet address is unavailable', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture(
      { after: own },
      {
        ...RES_0144,
        attachments: [{ pk: 4001, model_type: 'part', model_id: 144, comment: 'Datasheet' }],
      },
      'native-agent/3',
    )
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 8,
        lots_per_session: { research: 1, images: 1 },
      }),
    )
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'fill_gaps_1'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const research = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.deepEqual(research.match!.mode, {
      stage: 'research',
      mode: 'gaps',
      fields: ['parameters'],
    })
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
      evidenceDelivery: 'inline',
    })
    own(() => server.close())
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    const token = await running(fixture, research.attemptId)
    await withClients(async (open) => {
      const reply = await call(await open(server.url, token), 'propose', {
        proposal: researchOutput(a.id, manifest, {
          datasheet: { url: 'https://maker.example/r.pdf', pages: [1], sources: [note] },
        }),
      })
      assert.strictEqual(reply.error, 'web_source_unavailable', JSON.stringify(reply))
    })
  })

  test('a decision doesn’t carry to a new operator identity: it is decided afresh, and old work waits', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, part, a } = await operatorLots(fixture, null)
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    const [, research] = await stageJobs(fixture, a.id)
    const decided = (await readMatch(fixture, capture.batch.id)).lots.find(
      (l) => l.lot_id === a.id,
    )!
    // The operator confirms an MPN and manufacturer that find nothing.
    const refs = await observe(fixture, capture.batch.id)
    const spec = capture.batch.parts.find((item) => item.id === part.id)!.choice
    if (spec.mode === 'create') {
      await capture.edit({
        kind: 'part',
        id: part.id,
        choice: {
          mode: 'create',
          spec: { ...spec.spec, manufacturer: { company: refs.company, mpn: 'ZZ-404' } },
        },
      })
    }
    await settleMatch(fixture, reader)
    // The New Part decision was for the earlier identifiers; the new ones are decided afresh.
    const renewed = (await readMatch(fixture, capture.batch.id)).lots.find(
      (l) => l.lot_id === a.id,
    )!
    assert.deepEqual(decided.outcome?.basis, { kind: 'decision', decision: 'new_part' })
    assert.deepEqual(renewed.outcome?.basis, { kind: 'clear' })
    assert.notStrictEqual(renewed.outcome?.revision, decided.outcome?.revision)
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', research.match),
    )
    assert.strictEqual(gate.allowed, false)
    const [, requeued] = await stageJobs(fixture, a.id)
    assert.notStrictEqual(requeued.attemptId, research.attemptId)
    assert.strictEqual(requeued.match?.outcome?.revision, renewed.outcome?.revision)
  })

  test('a lot relinked in Capture away from its decided Part is asked about again before work runs', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, part, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const [images] = await stageJobs(fixture, a.id)
    // The operator moves the lot back to the shared draft: the decision no longer binds it.
    const current = (await fixture.http(`/batches/${capture.batch.id}`)).value as CaptureSnapshotDto
    const moved = await fixture.http(`/batches/${capture.batch.id}/edits`, {
      expected_revision: current.revision,
      change: { kind: 'lot', id: a.id, part_subject_id: part.id },
    })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    const lot = async () =>
      (await readMatch(fixture, capture.batch.id)).lots.find((item) => item.lot_id === a.id)!
    const gate = () =>
      transaction(fixture.runner.pool, (client) => matchGate(client, a.id, 'images', images.match))
    assert.strictEqual((await gate()).allowed, false)
    assert.deepEqual(await settleMatch(fixture, reader), ['question'])
    assert.strictEqual((await lot()).state, 'question')
    assert.strictEqual((await gate()).allowed, false)
  })

  test('a lot relinked before its drift search settles offers no old target or location, and confirming it is refused', async (t) => {
    const { fixture, reader } = await matchFixture(t, {
      ...RES_0144,
      stock: [{ pk: 7201, part: 144, quantity: '20', location: 44 }],
    })
    const { capture, part, a, b } = await operatorLots(fixture, MPN)
    const batchId = capture.batch.id
    await settleMatch(fixture, reader)
    for (const lot of [a, b]) {
      const question = openQuestion(await readMatch(fixture, batchId), lot.id)!
      const answered = await fixture.http(
        `/batches/${batchId}/match/questions/${question.id}/answers`,
        answer(question, 'add_stock_1'),
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    }
    const context = fixture.config.targetContextId
    const drawer = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label)
     VALUES($1,$2,$3,$4,'location','44','Drawer 4')`,
      [drawer, batchId, fixture.config.targetId, context],
    )
    const records = recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: context,
      },
      fixture.config,
      false,
    )
    const proposedFor = async () =>
      (await records(batchId)).records
        .find((record) => record.key === 'location:proposed:44')
        ?.location_proposal?.reasons.map((reason) => [reason.lot_id, reason.part_pk])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])))
    assert.deepEqual(
      await proposedFor(),
      [
        [a.id, '144'],
        [b.id, '144'],
      ].sort((x, y) => x[0].localeCompare(y[0])),
    )

    // The operator moves A back to the shared draft before the drift search settles.
    const edit = async (change: unknown) => {
      const current = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      return fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change,
      })
    }
    const moved = await edit({ kind: 'lot', id: a.id, part_subject_id: part.id })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    const drifted = (await readMatch(fixture, batchId)).lots.find((item) => item.lot_id === a.id)!
    assert.strictEqual(drifted.state, 'searching')
    assert.strictEqual(drifted.target, undefined)
    assert.strictEqual(drifted.outcome, undefined)
    assert.deepEqual(drifted.candidates, [])
    assert.deepEqual(await proposedFor(), [[b.id, '144']])

    // An already open panel's confirmation of the overtaken proposal is refused; B's still saves.
    const confirm = (lotId: string) =>
      edit({
        kind: 'confirm_location',
        lot_id: lotId,
        part_pk: '144',
        location: {
          observation_id: drawer,
          target_context_id: context,
          model: 'location',
          pk: '44',
        },
      })
    const stale = await confirm(a.id)
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual((stale.value as { code: string }).code, 'location_proposal_stale')
    const saved = await confirm(b.id)
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
    const lotB = (saved.value as CaptureSnapshotDto).lots.find((lot) => lot.id === b.id)!
    assert.deepEqual(lotB.location, {
      mode: 'set',
      value: { observation_id: drawer, target_context_id: context, model: 'location', pk: '44' },
    })
    // A location nothing proposes for the lot is refused too.
    const elsewhere = await edit({
      kind: 'confirm_location',
      lot_id: b.id,
      part_pk: '144',
      location: { observation_id: drawer, target_context_id: context, model: 'location', pk: '45' },
    })
    assert.strictEqual(elsewhere.status, 409, JSON.stringify(elsewhere.value))
  })

  test('New Part gives a lot moved off every Part a draft of its own', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const first = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const added = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${first.id}/answers`,
      answer(first, 'add_stock_1'),
    )
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    // Review's Move lots with no destination leaves the lot on no Part.
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=NULL WHERE id=$1', [a.id])
    await settleMatch(fixture, reader)
    const again = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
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
    const asked = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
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
    const now = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    assert.notStrictEqual(now.id, asked.id)
    const stale = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${asked.id}/answers`,
      answer(asked, 'add_stock_1'),
    )
    assert.strictEqual((stale.value as { code: string }).code, 'stale_question')
  })
})
