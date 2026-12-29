import { ownedResources, ownedTask, type Own } from '@invimport/test-kit/owned'
import { deferred, testCleanup, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { seedPhoto } from '#test/support/sessions.ts'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { captureLogs, failOnWarnings, type CapturedLogs } from '#test/support/logs.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe, type TestContext } from 'vitest'
import type {
  BatchAttentionDto,
  BatchMatchDto,
  CaptureSnapshotDto,
  MatchQuestionDto,
  StageProfileId,
} from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader, type MatchReader } from '#/inventory/match-reads.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import {
  settleInTransaction,
  settlePendingSearches,
  MatchDeferFailed,
  type MatchOutcome,
  type MatchSearch,
} from '#/processing/match/settle.service.ts'
import {
  MATCH_SWEEP_APPLICATION,
  MATCH_SWEEP_CONNECTIONS,
  matchSweepRuns,
  startMatchSweep,
  type SweepOptions,
} from '#/processing/match/sweep.service.ts'
import { UI_EVENT_CHANNEL } from '#/processing/match/ui-events-channel.ts'
import { systemClock } from '#/time/clock.ts'
import { fastClock, useSystemClock } from '#test/support/clocks.ts'
import { until } from '@invimport/test-kit/io'
import type { Pool, PoolClient, QueryResult } from 'pg'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { currentBinding, decodeRequest } from '#/processing/match/state.service.ts'
import { database, transaction } from '#/db/database.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { inventoryFake, type MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { processingFixture } from '#test/support/processing.ts'
import {
  formedBatch,
  photoWithNote,
  settleMatch,
  type Fixture,
} from '#test/support/lot-pipeline.ts'
import { call, requeueLot, running, withClients } from '#test/support/stage-sessions.ts'
import { citations, inputOf, researchOutput } from '#test/support/stage-outputs.ts'
import { runSessionTurn, syntheticSessionDriver } from '#/agents/session/session-runner.service.ts'
import { claimSessionSlot } from '#/agents/session/slots.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'

useSystemClock()

describe('match', () => {
  const MPN = 'RC0603FR-0710KL'
  const YAGEO = '61'

  /** An InvenTree with RES-0144 under the Yageo MPN: an image, no datasheet, one key parameter empty. */
  const RES_0144: MatchFakeRecords = {
    categories: [
      { pk: 80, name: 'Passives' },
      { pk: 81, name: 'Resistors', parent: 80 },
    ],
    parts: [
      {
        pk: 144,
        name: '10k resistor 0603',
        ipn: 'RES-0144',
        category: 81,
        image: '/media/part_images/r.png',
      },
    ],
    manufacturerParts: [
      { pk: 501, part: 144, mpn: MPN, manufacturer: 61, manufacturer_name: 'Yageo Corporation' },
    ],
    parameters: [{ pk: 3001, model_type: 'part', model_id: 144, template: 201, data: '10k' }],
    categoryParameters: [
      { pk: 311, category: 81, template: 201 },
      { pk: 312, category: 80, template: 202 },
    ],
  }

  async function matchFixture(
    t: TestHooks,
    records: MatchFakeRecords = {},
    profileId: StageProfileId = 'synthetic-session/1',
  ) {
    const fixture = await processingFixture({ profileId })
    fixture.config.syntheticRoute = 'local'
    testCleanup(t).after(() => fixture.dispose())
    const fake = await inventoryFake(fixture.db.pool)
    testCleanup(t).after(() => fake.close())
    await fake.seedMatch(records)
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
    return { fixture, fake, reader }
  }

  /** Retains catalogue observations a Part spec can cite, as the pickers would. */
  async function observe(fixture: Fixture, batchId: string) {
    const category = randomUUID()
    const company = randomUUID()
    const context = fixture.config.targetContextId
    for (const [id, model, pk, label, mapping] of [
      [category, 'category', '81', 'Resistors', { kind: 'category' }],
      [
        company,
        'company',
        YAGEO,
        'Yageo',
        { kind: 'company', manufacturer: true, supplier: false },
      ],
    ] as const) {
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)`,
        [id, batchId, fixture.config.targetId, context, model, pk, label, mapping],
      )
    }
    return {
      category: {
        observation_id: category,
        target_context_id: context,
        model: 'category' as const,
        pk: '81',
      },
      company: {
        observation_id: company,
        target_context_id: context,
        model: 'company' as const,
        pk: YAGEO,
      },
    }
  }

  /** Two operator lots sharing a draft Part whose spec the operator confirms with `mpn`. */
  async function operatorLots(fixture: Fixture, mpn: string | null) {
    const capture = await fixture.seedCapture()
    const refs = await observe(fixture, capture.batch.id)
    await capture.edit({ kind: 'add_part', label: 'Resistor' })
    const part = capture.batch.parts[0]
    for (const lot of [capture.packetA, capture.packetB]) {
      await capture.edit({ kind: 'lot', id: lot.id, part_subject_id: part.id })
    }
    await capture.edit({
      kind: 'part',
      id: part.id,
      choice: {
        mode: 'create',
        spec: {
          name: mpn ?? 'Mystery resistor',
          category: refs.category,
          parameters: [],
          manufacturer: mpn ? { company: refs.company, mpn } : null,
          supplier: null,
          tags: [],
        },
      },
    })
    return { capture, part, a: capture.packetA, b: capture.packetB }
  }

  async function readMatch(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }

  async function stageJobs(fixture: Fixture, lotId: string) {
    // Lots queued since wait unclaimed until the session worker's claim groups them.
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const rows = await fixture.db.pool.query<{
      stage: string
      attempt_id: string
      attempt_state: string
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT j.stage,a.id AS attempt_id,a.state AS attempt_state,i.manifest_bytes,i.manifest_digest
     FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
     JOIN processing_attempt_lot ml ON ml.attempt_id=a.id AND ml.job_id=j.id
     JOIN processing_input i ON i.id=ml.input_id
     WHERE j.subject_id=$1 AND j.stage IN ('research','images') ORDER BY j.stage`,
      [lotId],
    )
    return rows.rows.map((row) => {
      const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
      return {
        stage: row.stage,
        attemptId: row.attempt_id,
        state: row.attempt_state,
        match: 'match' in input ? input.match : undefined,
      }
    })
  }

  function answer(question: MatchQuestionDto, optionId: string) {
    return {
      expected_question_revision: question.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: optionId } }],
    }
  }

  function openQuestion(match: BatchMatchDto, lotId: string) {
    return match.questions.find(
      (question) => question.lot_id === lotId && question.state === 'open',
    )
  }

  test('an operator lot with a confirmed MPN and manufacturer is searched, and a clear search queues both stages', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, '1N4148W-7-F')
    const before = await readMatch(fixture, capture.batch.id)
    assert.strictEqual(before.pipeline, 'match')
    const lot = before.lots.find((item) => item.lot_id === a.id)!
    assert.strictEqual(lot.state, 'searching')
    assert.deepEqual(lot.identity, { kind: 'operator', revision: '1' })
    assert.strictEqual(lot.searchable, true)
    // Nothing starts while the search is pending.
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const after = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(after.state, 'clear')
    assert.strictEqual(after.verdict, 'none')
    assert.strictEqual(after.outcome?.basis.kind, 'clear')
    const jobs = await stageJobs(fixture, a.id)
    assert.deepEqual(
      jobs.map((job) => [job.stage, job.match?.mode.mode, job.match?.outcome?.revision]),
      [
        ['images', 'full', after.outcome!.revision],
        ['research', 'full', after.outcome!.revision],
      ],
    )
    // The Processing read says the batch has the Match step in place of Inventory.
    const processing = await fixture.http(`/batches/${capture.batch.id}/processing`)
    assert.strictEqual((processing.value as { pipeline?: string }).pipeline, 'match')
  })

  test('an operator lot with a name but no manufacturer is asked about, not searched or researched', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, null)
    await settleMatch(fixture, reader)
    const match = await readMatch(fixture, capture.batch.id)
    const question = openQuestion(match, a.id)!
    assert.strictEqual(question.kind, 'unresolved')
    const step = question.steps[0]
    assert.strictEqual(step.answer.kind, 'choice')
    assert.deepEqual(
      step.answer.kind === 'choice' ? step.answer.options.map((option) => option.id) : [],
      ['new_part', 'already_imported'],
    )
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    // A weak key never reaches InvenTree.
    assert.strictEqual(
      (await fake.records()).filter((record) => record.path.startsWith('/api/company/part/'))
        .length,
      0,
    )
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(
      (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
      [
        ['images', 'full'],
        ['research', 'full'],
      ],
    )
  })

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

  test('InvenTree unavailable holds both stages until Check again can search', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, '1N4148W-7-F')
    await fake.fault('read_unavailable')
    await settleMatch(fixture, reader)
    const held = (await readMatch(fixture, capture.batch.id)).lots.find(
      (lot) => lot.lot_id === a.id,
    )!
    assert.strictEqual(held.state, 'unavailable')
    assert.deepEqual(held.waits, ['research', 'images'])
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    await fake.fault('none')
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    assert.strictEqual(
      (await readMatch(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state,
      'clear',
    )
    assert.strictEqual((await stageJobs(fixture, a.id)).length, 2)
  })

  test('a result settles only as the latest search, and an answer waits for a newer search', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    // Two searches on the same identity: generation 2 is read, then generation 3 settles first.
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    const second = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      'SELECT request_bytes FROM processing_match_search WHERE lot_id=$1 AND generation=2',
      [a.id],
    )
    const request = decodeRequest(second.rows[0].request_bytes)
    const early = await matchSearch(fixture.api.pool, fixture.config, reader)(request)
    // While a newer search is pending, the open question can't be answered.
    const refused = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(refused.status, 409)
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    const settled = await settleMatch(fixture, reader)
    assert.ok(settled.includes('discarded'))
    assert.ok(settled.includes('keep_question'))
    // The older result arriving after the newer one is discarded.
    assert.strictEqual(
      await transaction(fixture.api.pool, (client) =>
        settleInTransaction(client, fixture.config, request, early),
      ),
      'discarded',
    )
    // The question is the same one, answerable again now its pin holds.
    const accepted = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
  })

  /** The sweep as the API runs it, on a pool of its own, stopped before the fixture goes. */
  function ownSweep(
    own: Own,
    fixture: Fixture,
    reader: MatchReader,
    options: SweepOptions = { clock: systemClock },
    wrap: (search: MatchSearch) => MatchSearch = (search) => search,
  ) {
    const db = database(fixture.api.url, MATCH_SWEEP_CONNECTIONS, MATCH_SWEEP_APPLICATION)
    own(() => db.close())
    const sweep = startMatchSweep(
      db.pool,
      fixture.config,
      wrap(matchSearch(db.pool, fixture.config, reader)),
      options,
    )
    own(() => sweep.stop())
    return { db, sweep }
  }

  /** The backends listening for commits, as the sweep's listener does. */
  async function listenerPids(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity
       WHERE datname=current_database() AND application_name=$1 AND query=$2`,
      [MATCH_SWEEP_APPLICATION, `LISTEN ${UI_EVENT_CHANNEL}`],
    )
    return rows.rows.map((row) => row.pid)
  }

  async function unsettled(fixture: Fixture) {
    const rows = await fixture.db.pool.query(
      'SELECT 1 FROM processing_match_search WHERE settlement IS NULL',
    )
    return rows.rowCount ?? 0
  }

  test('a committed request still settles after the API restarts, on the deployed roles', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    const { a } = await operatorLots(fixture, '1N4148W-7-F')
    await fixture.stop()
    await fixture.start()
    // The API's own sweep finds the requests committed before the restart and settles them.
    failOnWarnings(t)
    ownSweep(own, fixture, reader)
    await until(
      'the sweep settles the requests committed before the restart',
      () => stageJobs(fixture, a.id),
      (jobs) => jobs.length >= 2,
      { timeoutMs: 30_000, intervalMs: 100 },
    )
    assert.strictEqual(await unsettled(fixture), 0)
  })

  /**
   * A sweep clock that suppresses timers beyond 5 s (so the 15 s fallback never fires) and
   * resolves `quiet` once the sweep schedules that fallback — i.e., after it is listening and its
   * catch-up pass has completed.
   */
  function quietSweepClock(scale: number) {
    const base = fastClock(scale, 5_000)
    const quiet = deferred<void>()
    const clock: typeof base = {
      ...base,
      after: (ms, fn) => {
        if (ms > 5_000) {
          quiet.resolve()
        }
        return base.after(ms, fn)
      },
    }
    return { clock, quiet: quiet.promise }
  }

  test('a commit wakes the running sweep without its fallback', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    // Sped-up gap (4x keeps the 5 s LISTEN timeout at 1.25 s), and no timer past 5 s fires.
    failOnWarnings(t)
    const { clock, quiet } = quietSweepClock(4)
    ownSweep(own, fixture, reader, { clock })
    await until(
      'the sweep listens',
      () => listenerPids(fixture),
      (pids) => pids.length === 1,
    )
    // Wait for the catch-up pass to finish and schedule the suppressed fallback, so only a notification can wake the next pass.
    await quiet
    const { a } = await operatorLots(fixture, '1N4148W-7-F')
    await until(
      'the notified sweep settles the new requests',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 10_000, intervalMs: 100 },
    )
    assert.ok((await stageJobs(fixture, a.id)).length >= 2)
  })

  test('a failed search is retried at its backoff by the quiet sweep, without its fallback', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    const calls: { at: number; lot: string }[] = []
    const failOnce =
      (search: MatchSearch): MatchSearch =>
      async (request) => {
        calls.push({ at: performance.now(), lot: request.lot_id })
        if (calls.length === 1) {
          throw new Error('search_failed')
        }
        return search(request)
      }
    // No timer further ahead than 5 s fires: the 2 s backoff can, the 15 s fallback can't.
    const { clock, quiet } = quietSweepClock(1)
    ownSweep(own, fixture, reader, { clock }, failOnce)
    await until(
      'the sweep listens',
      () => listenerPids(fixture),
      (pids) => pids.length === 1,
    )
    await quiet
    await operatorLots(fixture, '1N4148W-7-F')
    await until(
      'the failed request settles after its backoff',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 10_000, intervalMs: 100 },
    )
    // The failed lot's next search is its retry: due 2 s after the failure, plus scheduling.
    const [failed] = calls
    const retry = calls.slice(1).find((call) => call.lot === failed!.lot)
    const shown = calls.map((call) => `${call.lot.slice(-4)}@${Math.round(call.at - failed!.at)}`)
    assert.ok(
      retry !== undefined && retry.at - failed!.at >= 1_500 && retry.at - failed!.at <= 3_500,
      `searches (lot@ms): ${shown.join(', ')}`,
    )
  })

  test('with every HTTP connection held, the API’s registered sweep settles on its own two connections', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    await operatorLots(fixture, '1N4148W-7-F')
    // The sweep's searches wait for the gate, so none settles before the HTTP pool is held.
    const gate = deferred<void>()
    const gated: MatchReader = {
      ...reader,
      list: async (operation, timeoutMs) => {
        await gate.promise
        return reader.list(operation, timeoutMs)
      },
    }
    await fixture.stop()
    own(async () => gate.resolve())
    failOnWarnings(t)
    await fixture.start({ matchSweep: { reader: gated } })
    // Every checkout is joined before a failure is raised, so teardown releases each one taken.
    const held: PoolClient[] = []
    own(async () => held.forEach((client) => client.release()))
    const checkouts = await Promise.allSettled(
      Array.from({ length: fixture.api.pool.options.max }, () => fixture.api.pool.connect()),
    )
    for (const checkout of checkouts) {
      if (checkout.status === 'fulfilled') {
        held.push(checkout.value)
      }
    }
    const refused = checkouts.find((checkout) => checkout.status === 'rejected')
    if (refused) {
      throw refused.reason
    }
    gate.resolve()
    await until(
      'the sweep settles while the HTTP pool is exhausted',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 15_000, intervalMs: 100 },
    )
    const sessions = await fixture.db.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_stat_activity
       WHERE datname=current_database() AND usename=$1 AND application_name=$2`,
      [fixture.api.name, MATCH_SWEEP_APPLICATION],
    )
    assert.ok(Number(sessions.rows[0].count) >= 1)
    assert.ok(Number(sessions.rows[0].count) <= MATCH_SWEEP_CONNECTIONS)
  })

  test('a lost listener is logged once, the sweep keeps settling each second, and it listens again', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    const log = captureLogs(t)
    // Ten times real time: the 15 s fallback takes 1.5 s.
    ownSweep(own, fixture, reader, { clock: fastClock(10) })
    const [pid] = await until(
      'the sweep listens',
      () => listenerPids(fixture),
      (pids) => pids.length === 1,
    )
    await fixture.db.pool.query('SELECT pg_terminate_backend($1)', [pid])
    await until(
      'the loss is logged',
      () => events(log),
      (seen) => seen.includes('match_listen_failed'),
    )
    await operatorLots(fixture, '1N4148W-7-F')
    await until(
      'the sweep settles while it cannot listen',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 10_000, intervalMs: 50 },
    )
    await until(
      'the sweep listens again',
      () => listenerPids(fixture),
      (pids) => pids.length === 1 && pids[0] !== pid,
    )
    await until(
      'the recovery is logged',
      () => events(log),
      (seen) => seen.includes('match_listen_recovered'),
    )
    assert.deepEqual(
      events(log).filter((event) => String(event).startsWith('match_listen')),
      ['match_listen_failed', 'match_listen_recovered'],
    )
  })

  test('another batch of the same actor with the same key is a competing lot, and add stock is not offered', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const first = await operatorLots(fixture, '1N4148W-7-F')
    await settleMatch(fixture, reader)
    const second = await operatorLots(fixture, '1N4148W-7-F')
    await settleMatch(fixture, reader)
    // Lots of one batch never compete; the first batch settled clear before the second existed.
    assert.strictEqual(
      (await readMatch(fixture, first.capture.batch.id)).lots.find(
        (lot) => lot.lot_id === first.a.id,
      )!.state,
      'clear',
    )
    const match = await readMatch(fixture, second.capture.batch.id)
    const question = openQuestion(match, second.a.id)!
    assert.strictEqual(question.kind, 'candidates')
    assert.deepEqual(
      question.candidates.map((candidate) => candidate.kind),
      ['lot', 'lot'],
    )
    assert.deepEqual(
      question.steps[0].answer.kind === 'choice'
        ? question.steps[0].answer.options.map((option) => option.id)
        : [],
      ['new_part', 'already_imported'],
    )
  })

  /**
   * A representative approval of a lot's original contribution in the execution journal, written
   * with constraint triggers off: only the rows the import reference lookup reads.
   */
  async function approveContribution(
    fixture: Fixture,
    lotId: string,
    { actorId, stockPk }: { actorId: string; stockPk?: string },
  ) {
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      const ids = {
        approval: randomUUID(),
        preparation: randomUUID(),
        run: randomUUID(),
        operation: randomUUID(),
        key: randomUUID(),
      }
      const bytes = "'\\x7b7d'"
      await client.query(
        `INSERT INTO manual_preparation(id,batch_id,prepare_command_id,actor_id,target_revision,plan_bytes,plan_digest,
         review_bytes,review_digest,dependency_bytes,dependency_digest,preview_bytes)
       SELECT $1,l.batch_id,$2,$3,1,${bytes},sha256(${bytes}),${bytes},sha256(${bytes}),${bytes},sha256(${bytes}),${bytes}
       FROM capture_lot l WHERE l.id=$4`,
        [ids.preparation, randomUUID(), actorId, lotId],
      )
      await client.query(
        `INSERT INTO executor_approval(id,preparation_id,actor_id,deployment_id,target_id,context_id,source_id,original_key,plan_bytes,plan_digest)
       SELECT $1,$2,$3,$4,$5,$6,l.source_id,$7,'\\x7b7d',sha256('\\x7b7d') FROM capture_lot l WHERE l.id=$8`,
        [
          ids.approval,
          ids.preparation,
          actorId,
          randomUUID(),
          fixture.config.targetId,
          fixture.config.targetContextId,
          ids.key,
          lotId,
        ],
      )
      await client.query(
        'INSERT INTO executor_run(id,approval_id,command_id,target_id,original_key) VALUES ($1,$2,$3,$4,$5)',
        [ids.run, ids.approval, randomUUID(), fixture.config.targetId, ids.key],
      )
      await client.query(
        `INSERT INTO executor_operation(run_id,operation_key,target_id,original_key,contribution_key,request_bytes,request_digest)
       SELECT $1,$2,$3,$4,l.contribution_key,'\\x7b7d',sha256('\\x7b7d') FROM capture_lot l WHERE l.id=$5`,
        [ids.run, ids.operation, fixture.config.targetId, ids.key, lotId],
      )
      if (stockPk) {
        await client.query(
          "INSERT INTO executor_effect(intent_id,run_id,operation_key,certainty,remote_pk) VALUES ($1,$2,$3,'confirmed',$4)",
          [randomUUID(), ids.run, ids.operation, stockPk],
        )
      }
      await client.query('COMMIT')
      return ids.run
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  test('an approved original contribution is a hit that offers only already imported, whatever its stock', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    // A's stock was created and later deleted; B was approved by another operator.
    const run = await approveContribution(fixture, a.id, {
      actorId: fixture.config.actorId,
      stockPk: '7999',
    })
    await approveContribution(fixture, b.id, { actorId: randomUUID() })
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

  test('a queued stage waits at its claim, and Start refuses, while a newer search is pending', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, deps } = batch
    const lot = await batch.lot('16 mhz crystal')
    const [images, research] = await batch.successors(lot.id)
    assert.strictEqual(research.stage, 'research')
    assert.strictEqual(research.attempt_state, 'queued')
    // Examine's lots have no strong key yet, so Match settled them clear; Check again searches anew.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.strictEqual(
      await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
      'queued',
    )
    const held = await fixture.db.pool.query<{ state: string; turn_count: string }>(
      'SELECT a.state, s.turn_count::text FROM processing_attempt a JOIN agent_session s ON s.attempt_id=a.id WHERE a.id=$1',
      [research.attempt_id],
    )
    assert.deepEqual(held.rows[0], { state: 'queued', turn_count: '0' })
    const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    const start = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: snapshot.revision,
      subject_ids: [lot.id],
      stages: ['images'],
    })
    assert.strictEqual(start.status, 409, JSON.stringify(start.value))
    assert.strictEqual((start.value as { code: string }).code, 'match_waiting')
    // The same result keeps the outcome, so the queued attempts are the ones that run.
    assert.deepEqual(await settleMatch(fixture), ['keep'])
    assert.deepEqual(
      (await batch.successors(lot.id)).map((row) => row.attempt_id),
      [images.attempt_id, research.attempt_id],
    )
    assert.notStrictEqual(
      await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
      'queued',
    )
  })

  test('a clear search after add stock asks again, every time, until the operator decides', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const match = await readMatch(fixture, capture.batch.id)
    const questions = [openQuestion(match, a.id)!, openQuestion(match, b.id)!]
    await fixture.http(`/batches/${capture.batch.id}/match/answers`, {
      answers: questions.map((question) => ({
        question_id: question.id,
        expected_question_revision: question.revision,
        option_id: 'add_stock_1',
      })),
    })
    // RES-0144 loses the MPN: A's search now finds nothing, twice over.
    await fixture.db.pool.query('DELETE FROM fake_match_manufacturer_part WHERE pk=501')
    for (const round of [1, 2]) {
      await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
      await settleMatch(fixture, reader)
      const lot = (await readMatch(fixture, capture.batch.id)).lots.find(
        (item) => item.lot_id === a.id,
      )!
      assert.strictEqual(lot.state, 'question', `round ${round}`)
      assert.strictEqual(
        openQuestion(await readMatch(fixture, capture.batch.id), a.id)!.kind,
        'target_lost',
      )
      assert.deepEqual(
        (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
        [['images', 'stock']],
      )
    }
    const lost = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${lost.id}/answers`,
      answer(lost, 'new_part'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const partOf = (lotId: string) =>
      snapshot.parts.find(
        (part) => part.id === snapshot.lots.find((lot) => lot.id === lotId)!.part_subject_id,
      )!
    assert.strictEqual(partOf(a.id).choice.mode, 'unset')
    const peer = partOf(b.id).choice
    assert.strictEqual(peer.mode === 'set' ? peer.value.pk : null, '144')
  })

  test('removing the confirmed manufacturer asks again and holds work sealed for the old keys', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, part, a } = await operatorLots(fixture, '1N4148W-7-F')
    await settleMatch(fixture, reader)
    const [, research] = await stageJobs(fixture, a.id)
    const spec = capture.batch.parts.find((item) => item.id === part.id)!.choice
    assert.strictEqual(spec.mode, 'create')
    if (spec.mode === 'create') {
      await capture.edit({
        kind: 'part',
        id: part.id,
        choice: { mode: 'create', spec: { ...spec.spec, manufacturer: null } },
      })
    }
    await settleMatch(fixture, reader)
    assert.strictEqual(
      openQuestion(await readMatch(fixture, capture.batch.id), a.id)!.kind,
      'unresolved',
    )
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', research.match),
    )
    assert.strictEqual(gate.allowed, false)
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

  test('a changed gap asks again, and an equivalent repeat search keeps the open question', async (t) => {
    const imageless: MatchFakeRecords = {
      ...RES_0144,
      parts: [{ pk: 144, name: '10k resistor 0603', ipn: 'RES-0144', category: 81 }],
      categoryParameters: [],
      attachments: [{ pk: 4001, model_type: 'part', model_id: 144, comment: 'Datasheet' }],
    }
    const { fixture, reader } = await matchFixture(t, imageless)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const before = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const options = (question: MatchQuestionDto) =>
      question.steps[0].answer.kind === 'choice'
        ? question.steps[0].answer.options.map((option) => option.id)
        : []
    assert.deepEqual(options(before), [
      'add_stock_1',
      'fill_gaps_1',
      'new_part',
      'already_imported',
    ])
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    assert.strictEqual(
      openQuestion(await readMatch(fixture, capture.batch.id), a.id)!.id,
      before.id,
    )
    // The Part gains its image: nothing is left to fill, so the question is asked afresh.
    await fixture.db.pool.query(
      "UPDATE fake_match_part SET image='/media/part_images/r.png' WHERE pk=144",
    )
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    const after = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    assert.notStrictEqual(after.id, before.id)
    assert.deepEqual(options(after), ['add_stock_1', 'new_part', 'already_imported'])
    const stale = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${before.id}/answers`,
      answer(before, 'fill_gaps_1'),
    )
    assert.strictEqual((stale.value as { code: string }).code, 'stale_question')
  })

  test('a search spanning multiple responses stays unavailable even if a later row would match', async (t) => {
    const crowd = Array.from({ length: 120 }, (_, index) => ({
      pk: 400 + index,
      name: `Aaa crowd ${String(index).padStart(3, '0')}`,
      description: 'Cross-reference for ZX-1',
    }))
    const { fixture, reader } = await matchFixture(t, {
      parts: [...crowd, { pk: 900, name: 'ZX-1' }],
    })
    const { capture, a } = await operatorLots(fixture, 'ZX-1')
    await settleMatch(fixture, reader)
    const lot = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(lot.state, 'unavailable')
    assert.strictEqual(lot.verdict, undefined)
    assert.deepEqual(lot.candidates, [])
  })

  test('a generation settles once: a duplicate sweep’s result never replaces it', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    const { a } = await operatorLots(fixture, MPN)
    const pending = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      'SELECT request_bytes FROM processing_match_search WHERE lot_id=$1 AND settlement IS NULL',
      [a.id],
    )
    const request = decodeRequest(pending.rows[0].request_bytes)
    const search = matchSearch(fixture.api.pool, fixture.config, reader)
    const found = await search(request)
    await fake.fault('read_unavailable')
    const unavailable = await search(request)
    assert.strictEqual(unavailable.searched, 'unavailable')
    const settle = (result: typeof found) =>
      transaction(fixture.api.pool, (client) =>
        settleInTransaction(client, fixture.config, request, result),
      )
    assert.strictEqual(await settle(found), 'question')
    assert.strictEqual(await settle(unavailable), 'discarded')
    const row = await fixture.db.pool.query<{ settlement: string; result_bytes: Buffer }>(
      'SELECT settlement,result_bytes FROM processing_match_search WHERE lot_id=$1 AND generation=$2',
      [a.id, request.generation],
    )
    assert.strictEqual(row.rows[0].settlement, 'settled')
    assert.strictEqual(JSON.parse(row.rows[0].result_bytes.toString()).searched, 'remote')
  })

  test('a lot Review retired leaves the Match read, its question superseded', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    await fixture.db.pool.query(
      'INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id) VALUES ($1,$2,$3,$4)',
      [capture.batch.id, a.id, capture.batch.revision, fixture.config.actorId],
    )
    const match = await readMatch(fixture, capture.batch.id)
    assert.deepEqual(
      match.lots.map((lot) => lot.lot_id),
      [b.id],
    )
    const retired = match.questions.find((question) => question.lot_id === a.id)!
    assert.strictEqual(retired.state, 'superseded')
    const refused = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${retired.id}/answers`,
      answer(retired, 'new_part'),
    )
    assert.strictEqual((refused.value as { code: string }).code, 'stale_question')
  })

  test('a request the session worker committed settles through the API sweep after a restart', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const before = await batch.successors(crystal.id)
    const [identity] = await batch.identities(crystal.id)
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    // Examine republishes the identity on the worker's writer role: only the request commits.
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(fixture, batch.leadAttempt))
      const published = await call(lead, 'propose', { proposal: value.rows[0].value })
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    })
    const pending = await fixture.db.pool.query(
      'SELECT 1 FROM processing_match_search WHERE lot_id=$1 AND settlement IS NULL',
      [crystal.id],
    )
    assert.strictEqual(pending.rowCount, 1)
    // The API restarts with the sweep wired as `main.ts` wires it, and settles the request.
    await fixture.stop()
    failOnWarnings(t)
    await fixture.start({
      matchSweep: { reader: undefined },
    })
    const deadline = Date.now() + 30_000
    const research = before.find((row) => row.stage === 'research')!
    for (;;) {
      const after = await batch.successors(crystal.id)
      const queued = after.find((row) => row.stage === 'research')
      if (queued && queued.attempt_id !== research.attempt_id) {
        // A new identity with nothing to search with is identified first: Research identifies it
        // and Images waits, its earlier work stopped.
        assert.deepEqual(
          after.map((row) => [row.stage, row.attempt_state]),
          [
            ['images', 'superseded'],
            ['research', 'queued'],
          ],
        )
        break
      }
      assert.ok(Date.now() < deadline, 'the API sweep settled nothing')
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })

  test('a repeat search that can’t read InvenTree leaves the open question unanswerable until one can', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    // The part number as the operator typed it, with a space: Match asks InvenTree for its spellings.
    const { capture, a } = await operatorLots(fixture, 'RC0603FR -0710KL')
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    assert.strictEqual(question.kind, 'candidates')
    await fake.fault('read_unavailable')
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    const refused = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual((refused.value as { code: string }).code, 'match_waiting')
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    await fake.fault('none')
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    const accepted = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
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

  test('a part number that lengthens when upper-cased is still searched, and the sweep moves on', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, 'ß'.repeat(51))
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    assert.strictEqual(
      (await readMatch(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state,
      'clear',
    )
  })

  test('a question asked of an Examine identity since made stale waits for the next identity', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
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
    const question = openQuestion(await readMatch(fixture, batchId), crystal.id)!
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

  test('archiving a batch mid-search neither blocks its settlement nor the requests behind it', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t)
    const first = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    assert.strictEqual((await stageJobs(fixture, first.a.id)).length, 2)
    // RES-0144 appears, so the next search opens a question; the batch is archived before it settles.
    await fake.seedMatch(RES_0144)
    await fixture.http(`/batches/${first.capture.batch.id}/match/checks`, { lot_ids: [first.a.id] })
    await first.capture.edit({ kind: 'batch', archived: true })
    const second = await operatorLots(fixture, '1N4148W-7-F')
    const settled = await settleMatch(fixture, reader)
    assert.ok(settled.includes('question'), JSON.stringify(settled))
    assert.strictEqual(
      (await readMatch(fixture, second.capture.batch.id)).lots.find(
        (lot) => lot.lot_id === second.a.id,
      )!.state,
      'clear',
    )
  })

  test('a short page or a search past its budget settles as couldn’t search', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    const state = async () =>
      (await readMatch(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state
    // InvenTree counts a match its page leaves out.
    const short: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: (async (operation, timeoutMs) => {
        const page = await reader.list(operation, timeoutMs)
        return page.kind === 'found' ? { ...page, rows: [], count: page.count + 1 } : page
      }) as MatchReader['list'],
    }
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, short),
    )
    assert.strictEqual(await state(), 'unavailable')
    // Reads slower than the whole search's budget.
    const slow: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: (async (operation, timeoutMs) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return reader.list(operation, timeoutMs)
      }) as MatchReader['list'],
    }
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, slow, 100),
    )
    assert.strictEqual(await state(), 'unavailable')
    // Once InvenTree reads in full, the lot is asked about.
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    assert.strictEqual(await state(), 'question')
  })

  test('a request that keeps failing waits out a backoff, so the requests behind it settle', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const first = await operatorLots(fixture, MPN)
    const second = await operatorLots(fixture, '1N4148W-7-F')
    const failing: MatchSearch = async (request) => {
      if (request.batch_id === first.capture.batch.id) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    // The sweep takes one request at a time; the first batch's two fail and wait.
    for (let sweep = 0; sweep < 4; sweep += 1) {
      await settlePendingSearches(fixture.api.pool, fixture.config, failing, 1).catch(() => [])
    }
    const lots = (await readMatch(fixture, second.capture.batch.id)).lots
    assert.deepEqual(
      lots.map((lot) => lot.state),
      ['clear', 'clear'],
    )
    const deferred = await fixture.db.pool.query<{ attempts: number }>(
      'SELECT attempts FROM processing_match_search WHERE batch_id=$1 AND settlement IS NULL',
      [first.capture.batch.id],
    )
    assert.deepEqual(
      deferred.rows.map((row) => row.attempts),
      [1, 1],
    )
  })

  /** An operator lot whose question its own key opened, or that key's clear search. */
  async function withResearch(t: TestHooks, mpn: string, step: string, option?: string) {
    const { fixture, reader, fake } = await matchFixture(t, RES_0144)
    const { capture, part, a } = await operatorLots(fixture, mpn)
    const batchId = capture.batch.id
    const settle = () => settleMatch(fixture, reader)
    assert.deepEqual(await settle(), [step, step])
    const decide = async (chosen: string) => {
      const question = openQuestion(await readMatch(fixture, batchId), a.id)!
      const answered = await fixture.http(
        `/batches/${batchId}/match/questions/${question.id}/answers`,
        answer(question, chosen),
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    }
    if (option) {
      await decide(option)
    }
    const session = sessionTools({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
      imageBudget: new Map(),
      deliveredMedia: new Map(),
      figurePreviewWaitMs: 0,
    })
    /** Research, as queued now, publishes a match note naming the part number. */
    const note = async (key: { kind: string; value: string }) => {
      const job = (await stageJobs(fixture, a.id)).find((item) => item.stage === 'research')!
      const { manifest } = await inputOf(fixture, job.attemptId)
      const published = await session.propose(await running(fixture, job.attemptId), {
        proposal: researchOutput(a.id, manifest, {
          match_notes: [{ kind: 'alias', text: 'Cross-reference', key }],
        }),
      })
      assert.strictEqual(published.result.ok, true, JSON.stringify(published.result))
      assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
        'merged',
      ])
    }
    const checkAgain = async () => {
      const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a.id] })
      assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
      return settle()
    }
    const now = async () =>
      (await readMatch(fixture, batchId)).lots.find((item) => item.lot_id === a.id)!
    const gate = (stage: 'research' | 'images') =>
      transaction(fixture.runner.pool, (client) => matchGate(client, a.id, stage))
    return { fixture, fake, batchId, part, a, settle, decide, note, checkAgain, now, gate }
  }

  test('a match note Research adds while filling an operator lot’s Part leaves the decision in force', async (t) => {
    const lot = await withResearch(t, MPN, 'question', 'fill_gaps_1')
    await lot.note({ kind: 'mpn', value: '0603-10K' })
    assert.deepEqual(await lot.settle(), ['keep'])
    assert.strictEqual((await lot.gate('images')).allowed, true)
    assert.strictEqual((await lot.gate('research')).allowed, true)
    assert.deepEqual(await lot.checkAgain(), ['keep'])
    assert.strictEqual((await lot.gate('images')).allowed, true)
  })

  test('add stock on the Part a note found for an operator lot stands when checked again, and a relink drops the note', async (t) => {
    const lot = await withResearch(t, 'HOUSE-10K', 'clear')
    await lot.note({ kind: 'ipn', value: 'RES-0144' })
    assert.deepEqual(await lot.settle(), ['question'])
    await lot.decide('add_stock_1')
    assert.strictEqual((await lot.gate('images')).allowed, true)
    const { identity } = await lot.now()
    assert.deepEqual(await lot.checkAgain(), ['keep'])
    assert.deepEqual((await lot.now()).identity, identity)
    assert.strictEqual((await lot.gate('images')).allowed, true)
    // Back on their draft, the lot is searched by what the operator confirmed alone.
    const current = (await lot.fixture.http(`/batches/${lot.batchId}`)).value as CaptureSnapshotDto
    const moved = await lot.fixture.http(`/batches/${lot.batchId}/edits`, {
      expected_revision: current.revision,
      change: { kind: 'lot', id: lot.a.id, part_subject_id: lot.part.id },
    })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    await lot.settle()
    const after = await lot.now()
    assert.strictEqual(after.identity.notes, undefined)
    assert.notInclude(JSON.stringify(after.keys), 'RES-0144')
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

  test('a lot Match holds keeps no place in the slot queue ahead of runnable work', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const current = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (current.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 1,
      }),
    )
    const crystal = await batch.lot('16 mhz crystal')
    const led = await batch.lot('led 0603 red')
    const attempts = [...(await batch.successors(crystal.id)), ...(await batch.successors(led.id))]
    const created = await fixture.db.pool.query<{ id: string; subject_id: string }>(
      `SELECT a.id, j.subject_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE a.id = ANY($1::uuid[]) ORDER BY s.queued_since, a.id`,
      [attempts.map((row) => row.attempt_id)],
    )
    // Hold the lot with the oldest queued session; the other lot's first session, queued behind
    // it, still claims the one slot.
    const held = created.rows[0].subject_id
    const runnable = created.rows.find((row) => row.subject_id !== held)!
    assert.ok(created.rows.indexOf(runnable) > 0)
    await transaction(fixture.runner.pool, async (client) => {
      assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), false)
    })
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [held] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await transaction(fixture.runner.pool, async (client) => {
      assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), true)
    })
  })

  /** Binds a Part subject of the batch to the existing InvenTree Part `pk`, as the picker would. */
  async function existingPart(fixture: Fixture, batchId: string, pk: string) {
    const edit = async (change: unknown) => {
      const current = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const response = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change,
      })
      assert.strictEqual(response.status, 200, JSON.stringify(response.value))
      return response.value as CaptureSnapshotDto
    }
    const label = `Existing ${pk}`
    const added = await edit({ kind: 'add_part', label })
    const part = added.parts.find((item) => item.label === label)!
    const observation = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label)
     VALUES($1,$2,$3,$4,'part',$5,$6)`,
      [observation, batchId, fixture.config.targetId, fixture.config.targetContextId, pk, label],
    )
    await edit({
      kind: 'part',
      id: part.id,
      choice: {
        mode: 'set',
        value: {
          observation_id: observation,
          target_context_id: fixture.config.targetContextId,
          model: 'part',
          pk,
        },
      },
    })
    return { part, edit }
  }

  test('a chosen Part losing its photo changes queued Images work and preserves a peer cancellation', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, null)
    const batchId = capture.batch.id
    const { part, edit } = await existingPart(fixture, batchId, '144')
    for (const lot of [a, b]) {
      await edit({ kind: 'lot', id: lot.id, part_subject_id: part.id })
    }
    await settleMatch(fixture, reader)
    const [first] = await stageJobs(fixture, a.id)
    assert.deepEqual(first.match?.mode, { stage: 'images', mode: 'stock', part_image: false })
    const peer = await fixture.db.pool.query<{
      job_id: string
      revision: string
      attempt_id: string
    }>(
      "SELECT job_id,revision::text,attempt_id FROM processing_lot_work WHERE lot_id=$1 AND stage='images'",
      [b.id],
    )
    const { job_id, revision, attempt_id } = peer.rows[0]
    await cancelProcessing(fixture.api.pool, fixture.config, batchId, job_id, randomUUID(), {
      expected_revision: revision,
      attempt_id,
    })

    await fixture.db.pool.query('UPDATE fake_match_part SET image=NULL WHERE pk=144')
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a.id, b.id] })
    assert.strictEqual(check.status, 202)
    await settleMatch(fixture, reader)
    const [replacement] = await stageJobs(fixture, a.id)
    assert.deepEqual(replacement.match?.mode, { stage: 'images', mode: 'stock', part_image: true })
    const cancelled = await fixture.db.pool.query('SELECT state FROM processing_job WHERE id=$1', [
      job_id,
    ])
    assert.strictEqual(cancelled.rows[0].state, 'cancelled')
  })

  test('binding an operator lot to a previously observed Part records add stock and holds its stages if the Part is gone', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const research = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    const { part, edit } = await existingPart(fixture, capture.batch.id, '29')
    await edit({ kind: 'lot', id: a.id, part_subject_id: part.id })
    const gate = () =>
      transaction(fixture.runner.pool, (client) =>
        matchGate(client, a.id, 'research', research.match),
      )
    const before = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual(before.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(before.target?.part_pk, '29')
    const priorReads = (await fake.records()).length
    await fake.fault('part_not_found')
    assert.deepEqual(await settleMatch(fixture, reader), ['unavailable'])
    const reads = (await fake.records()).slice(priorReads)
    assert.deepEqual(
      reads.map((read) => [read.method, new URL(read.path, fake.origin).pathname]),
      [['GET', '/api/part/29/']],
    )
    const lot = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(lot.outcome?.revision, before.outcome?.revision)
    assert.strictEqual(lot.state, 'unavailable')
    assert.deepEqual(lot.waits, ['research', 'images'])
    assert.deepEqual(lot.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(lot.target?.part_pk, '29')
    assert.strictEqual(openQuestion(await readMatch(fixture, capture.batch.id), a.id), undefined)
    assert.strictEqual((await gate()).allowed, false)
  })

  test('a Records read sees one snapshot: a Part choice committed between its reads never puts the new Part’s decision on the old record', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const batchId = capture.batch.id
    const { part, edit } = await existingPart(fixture, batchId, '29')
    await edit({ kind: 'lot', id: a.id, part_subject_id: part.id })
    const later = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label)
     VALUES($1,$2,$3,$4,'part','30','Existing 30')`,
      [later, batchId, fixture.config.targetId, fixture.config.targetContextId],
    )
    const scope = {
      actorId: fixture.config.actorId,
      targetId: fixture.config.targetId,
      targetContextId: fixture.config.targetContextId,
    }
    // After Capture is read, the operator switches the Part to 30, committing its decision.
    let switched = false
    const read = recordsReader(fixture.api.pool, scope, fixture.config, false, {
      afterCapture: async () => {
        await edit({
          kind: 'part',
          id: part.id,
          choice: {
            mode: 'set',
            value: {
              observation_id: later,
              target_context_id: fixture.config.targetContextId,
              model: 'part',
              pk: '30',
            },
          },
        })
        switched = true
      },
    })
    const records = await read(batchId)
    assert.strictEqual(switched, true)
    const record = records.records.find((item) => item.key === `part:${part.id}`)!
    assert.deepEqual(record.mapped, { model: 'part', pk: '29' })
    assert.strictEqual(record.match_target?.part_pk, '29')
    // The next read sees the switch whole.
    const after = await recordsReader(fixture.api.pool, scope, fixture.config, false)(batchId)
    const now = after.records.find((item) => item.key === `part:${part.id}`)!
    assert.deepEqual(now.mapped, { model: 'part', pk: '30' })
    assert.strictEqual(now.match_target?.part_pk, '30')
  })

  test('a lot relinked by a path that asks Match nothing keeps no place in the slot queue', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const current = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (current.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 1,
      }),
    )
    const crystal = await batch.lot('16 mhz crystal')
    const led = await batch.lot('led 0603 red')
    const attempts = [...(await batch.successors(crystal.id)), ...(await batch.successors(led.id))]
    const created = await fixture.db.pool.query<{ id: string; subject_id: string }>(
      `SELECT a.id, j.subject_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE a.id = ANY($1::uuid[]) ORDER BY s.queued_since, a.id`,
      [attempts.map((row) => row.attempt_id)],
    )
    const held = created.rows[0].subject_id
    const runnable = created.rows.find((row) => row.subject_id !== held)!
    const { part } = await existingPart(fixture, batchId, '29')
    await transaction(fixture.runner.pool, async (client) => {
      assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), false)
    })
    // Written directly: no hook requests a search, so only the queue scan sees the new target.
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [
      held,
      part.id,
    ])
    await transaction(fixture.runner.pool, async (client) => {
      assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), true)
    })
  })

  /** A draft Part of the batch confirming `mpn` with the observed maker. */
  async function draftPart(fixture: Fixture, batchId: string, mpn: string) {
    const refs = await observe(fixture, batchId)
    const edit = async (change: unknown) => {
      const current = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const response = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change,
      })
      assert.strictEqual(response.status, 200, JSON.stringify(response.value))
      return response.value as CaptureSnapshotDto
    }
    const label = `Draft ${mpn}`
    const part = (await edit({ kind: 'add_part', label })).parts.find(
      (item) => item.label === label,
    )!
    await edit({
      kind: 'part',
      id: part.id,
      choice: {
        mode: 'create',
        spec: {
          name: mpn,
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn },
          supplier: null,
          tags: [],
        },
      },
    })
    return part
  }

  test('an operator lot moved to another draft by any path waits, then is searched for the new draft', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const before = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.strictEqual(before.match?.binding?.part_subject_id, capture.batch.parts[0].id)
    const other = await draftPart(fixture, capture.batch.id, '1N4148W-7-F')
    // Written as a Review move would, through no Capture edit hook.
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [
      a.id,
      other.id,
    ])
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', before.match),
    )
    assert.deepEqual(gate, { allowed: false, reason: 'binding_changed' })
    // The Match step shows it waiting before the sweep has even run.
    const waiting = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual([waiting.state, waiting.waits], ['searching', ['research', 'images']])
    // The sweep searches the new draft's identifiers, decided afresh; the stale attempt is replaced.
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    const after = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.notStrictEqual(after.attemptId, before.attemptId)
    assert.strictEqual(after.match?.binding?.part_subject_id, other.id)
    const requested = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      'SELECT request_bytes FROM processing_match_search WHERE lot_id=$1 ORDER BY generation DESC LIMIT 1',
      [a.id],
    )
    assert.deepEqual(
      decodeRequest(requested.rows[0].request_bytes).keys.map((key) =>
        key.kind === 'mpn' ? key.mpn : key.kind,
      ),
      ['1N4148W-7-F'],
    )
    const now = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', after.match),
    )
    assert.strictEqual(now.allowed, true)
  })

  test('a stage sealed under an earlier outcome, as when New Part could not queue, keeps no queue place', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const current = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (current.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 1,
      }),
    )
    const crystal = await batch.lot('16 mhz crystal')
    const led = await batch.lot('led 0603 red')
    // The crystal's Images is sealed under an outcome revision Match no longer has in force.
    const crystalPins = (
      await fixture.db.pool.query<{ pin: string }>(
        `SELECT unnest(ARRAY(SELECT jsonb_array_elements_text(convert_from(i.manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids'))) AS pin
       FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
       JOIN processing_attempt_lot ml ON ml.attempt_id=a.id AND ml.job_id=j.id
       JOIN processing_input i ON i.id=ml.input_id WHERE j.subject_id=$1 AND j.stage='images'`,
        [crystal.id],
      )
    ).rows.map((row) => row.pin)
    const stale = await requeueLot(
      fixture,
      batch.batchId,
      crystal.id,
      'images',
      {
        outcome: { revision: '999', basis: { kind: 'decision', decision: 'add_stock' } },
        mode: { stage: 'images', mode: 'stock', part_image: false },
      },
      crystalPins,
    )
    // It is the oldest queued session.
    await fixture.db.pool.query(
      `UPDATE agent_session SET queued_since=queued_since - interval '1 hour' WHERE attempt_id=$1`,
      [stale],
    )
    const gate = await transaction(fixture.runner.pool, async (client) => {
      const sealed = await client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
        `SELECT i.manifest_bytes, i.manifest_digest FROM processing_attempt a
       JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
        [stale],
      )
      const input = decodeSessionInput(
        sealed.rows[0].manifest_bytes,
        sealed.rows[0].manifest_digest,
      )
      return matchGate(client, crystal.id, 'images', 'match' in input ? input.match : undefined)
    })
    assert.deepEqual(gate, { allowed: false, reason: 'outcome_changed' })
    const runnable = await fixture.db.pool.query<{ id: string }>(
      `SELECT a.id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE j.subject_id=$1 AND a.state='queued' ORDER BY s.queued_since, a.id LIMIT 1`,
      [led.id],
    )
    // Only the crystal's Research, still current, is ahead of the LED's first session.
    const crystalResearch = (await batch.successors(crystal.id)).find(
      (row) => row.stage === 'research',
    )!
    await fixture.db.pool.query(
      `UPDATE agent_session SET queued_since=now() + interval '1 hour' WHERE attempt_id=$1`,
      [crystalResearch.attempt_id],
    )
    await transaction(fixture.runner.pool, async (client) => {
      assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.rows[0].id), true)
    })
  })

  test('a Part the detail read finds gone is never offered to add stock to', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    const gone: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: reader.list.bind(reader) as MatchReader['list'],
      part: async (pk) => (pk === '144' ? { kind: 'not_found' } : reader.part(pk)),
    }
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, gone),
    )
    const lot = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual(lot.candidates, [])
    assert.strictEqual(openQuestion(await readMatch(fixture, capture.batch.id), a.id), undefined)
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

  test('a lot moved to a draft with the same identifiers keeps its outcome but not its sealed work', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const before = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    const twin = await draftPart(fixture, capture.batch.id, MPN)
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [
      a.id,
      twin.id,
    ])
    assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
    const after = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.strictEqual(after.match?.outcome?.revision, before.match?.outcome?.revision)
    assert.notStrictEqual(after.attemptId, before.attemptId)
    // Work sealed for the old draft can't resume, even under the same outcome.
    const stale = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', before.match),
    )
    assert.deepEqual(stale, { allowed: false, reason: 'binding_changed' })
  })

  for (const readySecondsAgo of [0, 60]) {
    test(`Start waits for an unassigned ready original (${readySecondsAgo}s old) before the first lead`, async (t) => {
      const { fixture, reader } = await matchFixture(t)
      const { capture, a } = await operatorLots(fixture, MPN)
      const batchId = capture.batch.id
      await settleMatch(fixture, reader)
      const before = await readMatch(fixture, batchId)
      await seedPhoto(fixture, batchId, { width: 640, height: 480 }, 'Unassigned', readySecondsAgo)
      const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const start = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: snapshot.revision,
        subject_ids: [a.id],
        stages: ['images'],
      })
      assert.strictEqual(start.status, 409, JSON.stringify(start.value))
      assert.strictEqual((start.value as { code: string }).code, 'match_waiting')
      assert.strictEqual(
        (
          await triggerExamine(fixture.writer.pool, fixture.config, {
            quietMs: 0,
          })
        ).created.length,
        1,
      )
      assert.deepEqual(await readMatch(fixture, batchId), before)
    })
  }

  test(
    'Start, an operator decision and Examine identity publication preserve fresh batch decisions in any order',
    { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 180_000 },
    async (t) => {
      const own = ownedResources(t)
      const { fixture, reader } = await matchFixture({ after: own }, RES_0144)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'start-before-examine-')))
      own(() => rm(root, { recursive: true, force: true }))
      const server = await startSessionToolServer({
        pool: fixture.runner.pool,
        writerPool: fixture.writer.pool,
        config: fixture.config,
        statusIntervalMs: 0,
      })
      own(() => server.close())
      // Each lane advances in causal order. Shuffling their turns exercises both sides of each race.
      const events = ['examine', 'examine', 'examine', 'match', 'match', 'start', 'start'] as const
      await check(
        'intake/fresh-batch-start',
        'operator decision',
        [fc.shuffledSubarray([...events], { minLength: events.length })],
        async (order) => {
          const { capture, a } = await operatorLots(fixture, MPN)
          const batchId = capture.batch.id
          let photo = false
          let attempt: string | undefined
          let searched = false
          let decided = false
          const operatorMatch = async () =>
            (await readMatch(fixture, batchId)).lots.find((lot) => lot.lot_id === a.id)
          for (const event of order) {
            if (event === 'examine') {
              const before = await operatorMatch()
              if (!photo) {
                await photoWithNote(fixture, batchId, 'Tray', '16 MHz crystal')
                photo = true
              } else if (!attempt) {
                await triggerExamine(fixture.writer.pool, fixture.config, {
                  quietMs: 0,
                })
                const lead = await fixture.db.pool.query<{ current_attempt_id: string }>(
                  "SELECT current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
                  [batchId],
                )
                assert.strictEqual(lead.rowCount, 1)
                attempt = lead.rows[0].current_attempt_id
              } else {
                const leadAttempt = attempt
                const result = await ownedTask(own, (signal) =>
                  runSessionTurn(
                    {
                      pool: fixture.runner.pool,
                      config: fixture.config,
                      toolUrl: server.url,
                      host: {
                        stateRoot: root,
                        codexExecutable: 'unused',
                        claudeExecutable: 'unused',
                        env: {},
                      },
                      drivers: { 'synthetic-session/1': syntheticSessionDriver },
                    },
                    leadAttempt,
                    signal,
                  ),
                )
                assert.strictEqual(result, 'finished')
                const batch = await readMatch(fixture, batchId)
                assert.ok(
                  batch.lots.some((lot) => lot.identity?.kind === 'examine'),
                  'lead published its identity',
                )
              }
              assert.deepEqual(await operatorMatch(), before)
            } else if (event === 'match') {
              if (!searched) {
                await settleMatch(fixture, reader)
                searched = true
              } else {
                const question = openQuestion(await readMatch(fixture, batchId), a.id)!
                const result = await fixture.http(
                  `/batches/${batchId}/match/questions/${question.id}/answers`,
                  answer(question, 'new_part'),
                )
                assert.strictEqual(result.status, 200, JSON.stringify(result.value))
                decided = true
              }
            } else {
              const snapshot = (await fixture.http(`/batches/${batchId}`))
                .value as CaptureSnapshotDto
              const result = await fixture.http(`/batches/${batchId}/processing`, {
                schema_version: 'bench-intake-processing/1',
                expected_capture_revision: snapshot.revision,
                subject_ids: [a.id],
                stages: ['images'],
              })
              assert.strictEqual(
                result.status,
                decided && (!photo || attempt) ? 202 : 409,
                JSON.stringify(result.value),
              )
            }
            const jobs: QueryResult<{ stage: string; subject_id: string | null }> =
              await fixture.db.pool.query(
                'SELECT stage,subject_id FROM processing_job WHERE batch_id=$1',
                [batchId],
              )
            assert.strictEqual(
              new Set(jobs.rows.map((job) => `${job.stage}/${job.subject_id}`)).size,
              jobs.rowCount,
            )
          }
        },
      )
    },
  )

  test('a Start that would take the batch past its job limit queues nothing, counted across lots', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    const jobs = async () =>
      Number(
        (
          await fixture.db.pool.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM processing_job WHERE batch_id=$1',
            [capture.batch.id],
          )
        ).rows[0].count,
      )
    // Placeholder jobs fill the batch to 99, so neither lot's two stages can be queued for it.
    const filler = await fixture.db.pool.connect()
    try {
      await filler.query('BEGIN')
      await filler.query('SET LOCAL session_replication_role = replica')
      await filler.query(
        `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
       SELECT gen_random_uuid(),$1,gen_random_uuid(),'research',gen_random_uuid(),'ready'
       FROM generate_series(1, 99 - $2::int)`,
        [capture.batch.id, await jobs()],
      )
      await filler.query('COMMIT')
    } finally {
      filler.release()
    }
    assert.strictEqual(await jobs(), 99)
    await settleMatch(fixture, reader)
    assert.strictEqual(await jobs(), 99)
    // Images for each lot fits alone; both together pass the limit, so neither is queued.
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const start = await fixture.http(`/batches/${capture.batch.id}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: snapshot.revision,
      subject_ids: [a.id, b.id],
      stages: ['images'],
    })
    assert.strictEqual((start.value as { code: string }).code, 'processing_capacity')
    assert.strictEqual(await jobs(), 99)
  })

  test('Parts gone since they were listed make room for the next, so a live match still asks', async (t) => {
    const pks = [401, 402, 403, 404, 405, 406]
    const { fixture, reader } = await matchFixture(t, {
      parts: pks.map((pk) => ({ pk, name: `ZX-7 batch ${pk}` })),
      manufacturerParts: pks.map((pk) => ({
        pk: 600 + pk,
        part: pk,
        mpn: 'ZX-7',
        manufacturer: 61,
        manufacturer_name: 'Yageo Corporation',
      })),
    })
    const { capture, a } = await operatorLots(fixture, 'ZX-7')
    const gone: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: reader.list.bind(reader) as MatchReader['list'],
      part: async (pk) => (pk === '406' ? reader.part(pk) : { kind: 'not_found' }),
    }
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, gone),
    )
    const lot = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual(
      lot.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['406'],
    )
    assert.strictEqual(
      openQuestion(await readMatch(fixture, capture.batch.id), a.id)?.kind,
      'candidates',
    )
  })

  test('the wake sweep passes over sessions Match holds and wakes the runnable ones behind them', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const led = await batch.lot('led 0603 red')
    const held = (await batch.successors(crystal.id)).map((row) => row.attempt_id)
    const runnable = (await batch.successors(led.id)).map((row) => row.attempt_id)
    // The crystal's sessions are the oldest; a pending search holds them.
    await fixture.db.pool.query(
      `UPDATE agent_session SET queued_since=queued_since - interval '1 hour' WHERE attempt_id=ANY($1)`,
      [held],
    )
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [crystal.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    // Every original command workflow has ended without claiming, so each queued session is due.
    const enqueued: string[] = []
    const scheduler = {
      getWorkflow: async (workflowId: string) =>
        workflowId.startsWith('resume:') ? undefined : { status: 'SUCCESS' },
      enqueue: async (options: { workflowID: string }) => {
        enqueued.push(options.workflowID)
      },
    }
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
    const woken = enqueued.map((workflowId) => workflowId.split(':')[1])
    assert.deepEqual(
      woken.filter((attemptId) => held.includes(attemptId)),
      [],
    )
    assert.deepEqual(
      [...woken.filter((attemptId) => runnable.includes(attemptId))].sort(),
      [...runnable].sort(),
    )
  })

  test('an MPN stored in another case is still found, as InvenTree search ignores case', async (t) => {
    const { fixture, reader } = await matchFixture(t, {
      parts: [{ pk: 700, name: 'Voltage regulator' }],
      manufacturerParts: [
        {
          pk: 701,
          part: 700,
          mpn: 'zx-7',
          manufacturer: 61,
          manufacturer_name: 'Yageo Corporation',
        },
      ],
    })
    const { capture, a } = await operatorLots(fixture, 'ZX-7')
    await settleMatch(fixture, reader)
    const lot = (await readMatch(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(lot.verdict, 'exact')
    assert.deepEqual(
      lot.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['700'],
    )
  })

  test('an operator lot that gains evidence waits for Examine instead of its old decision', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const before = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'images')!
    assert.strictEqual(before.match?.binding?.operator, true)
    // An observation joins the lot (its evidence row alone is enough for the binding), so Examine,
    // not the draft, identifies it from now on.
    const writer = await fixture.db.pool.connect()
    try {
      await writer.query('BEGIN')
      await writer.query('SET LOCAL session_replication_role = replica')
      await writer.query(
        `INSERT INTO capture_lot_evidence_observation(batch_id,lot_id,evidence_observation_id,revision)
       VALUES ($1,$2,gen_random_uuid(),1)`,
        [capture.batch.id, a.id],
      )
      await writer.query('COMMIT')
    } finally {
      writer.release()
    }
    const now = await transaction(fixture.db.pool, (client) => currentBinding(client, a.id))
    assert.deepEqual([now.operator, now.draft], [false, null])
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'images', before.match),
    )
    assert.deepEqual(gate, { allowed: false, reason: 'binding_changed' })
  })

  test('sealed /7 work for a lot Match has never seen waits for Check again', async (t) => {
    const { fixture } = await matchFixture(t)
    const capture = await fixture.seedCapture()
    const lot = capture.packetA
    const sealed = { outcome: null, mode: { stage: 'research' as const, mode: 'full' as const } }
    await requeueLot(fixture, capture.batch.id, lot.id, 'research', sealed, [])
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, lot.id, 'research', sealed),
    )
    assert.deepEqual(gate, { allowed: false, reason: 'held' })
    // A check that names no sealed Match state, as for a `/6` input's work, is allowed.
    const unsealed = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, lot.id, 'research'),
    )
    assert.strictEqual(unsealed.allowed, true)
  })

  test('a worker never starts /7 work queued before Match, and the wake sweep passes over it', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps } = batch
    // A batch with no lead: its lot was never searched, and its Research was queued without Match.
    const capture = await fixture.seedCapture()
    const lot = capture.packetA
    const sealed = { outcome: null, mode: { stage: 'research' as const, mode: 'full' as const } }
    const attempt = await requeueLot(fixture, capture.batch.id, lot.id, 'research', sealed, [])
    assert.strictEqual(await runSessionTurn(deps, attempt, new AbortController().signal), 'queued')
    const held = await fixture.db.pool.query<{ state: string; turn_count: string }>(
      'SELECT a.state, s.turn_count::text FROM processing_attempt a JOIN agent_session s ON s.attempt_id=a.id WHERE a.id=$1',
      [attempt],
    )
    assert.deepEqual(held.rows[0], { state: 'queued', turn_count: '0' })
    const enqueued: string[] = []
    const scheduler = {
      getWorkflow: async (workflowId: string) =>
        workflowId.startsWith('resume:') ? undefined : { status: 'SUCCESS' },
      enqueue: async (options: { workflowID: string }) => {
        enqueued.push(options.workflowID)
      },
    }
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
    assert.strictEqual(
      enqueued.some((workflowId) => workflowId.includes(attempt)),
      false,
    )
  })

  test('checking a whole batch skips a lot with nothing to search with, and one lot asked alone refuses', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    // A lot id with nothing to search with is skipped when the whole batch is checked.
    const several = await fixture.http(`/batches/${capture.batch.id}/match/checks`, {
      lot_ids: [a.id, randomUUID()],
    })
    assert.strictEqual(several.status, 202, JSON.stringify(several.value))
    assert.deepEqual(
      (several.value as { lots: { lot_id: string }[] }).lots.map((lot) => lot.lot_id),
      [a.id],
    )
    const alone = await fixture.http(`/batches/${capture.batch.id}/match/checks`, {
      lot_ids: [randomUUID()],
    })
    assert.strictEqual((alone.value as { code: string }).code, 'match_not_searchable')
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

  /** The pool, with every query and connection refused while `failing()` holds for its SQL. */
  function faultyPool(pool: Pool, failing: (sql: string) => boolean): Pool {
    return new Proxy(pool, {
      get(target, property, receiver) {
        if (property === 'query') {
          return (text: unknown, ...rest: unknown[]) => {
            const sql = typeof text === 'string' ? text : ((text as { text?: string }).text ?? '')
            if (failing(sql)) {
              return Promise.reject(new Error('database unreachable'))
            }
            return (target.query as (...args: unknown[]) => unknown)(text, ...rest)
          }
        }
        if (property === 'connect') {
          return (...args: unknown[]) =>
            failing('connect')
              ? Promise.reject(new Error('database unreachable'))
              : (target.connect as (...args: unknown[]) => unknown)(...args)
        }
        const value = Reflect.get(target, property, receiver) as unknown
        return typeof value === 'function' ? (value as Function).bind(target) : value
      },
    })
  }

  const events = (log: CapturedLogs) => log.records.map((record) => record.event)

  /** The sweep's own records; the API requests of the same test write theirs too. */
  const sweepLog = (t: TestContext) =>
    captureLogs(t, { keep: (record) => String(record.event).startsWith('match_') })

  async function dueNow(fixture: Fixture) {
    await fixture.db.pool.query(
      'UPDATE processing_match_search SET retry_after=NULL WHERE settlement IS NULL',
    )
  }

  test('the sweep recovers its settle run only once every failed request has left', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    const failing = await operatorLots(fixture, MPN)
    let failBatch: string | undefined = failing.capture.batch.id
    const search: MatchSearch = async (request) => {
      if (request.batch_id === failBatch) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    const { pass } = matchSweepRuns(fixture.api.pool, fixture.config, search, {
      clock: systemClock,
    })

    await pass()
    assert.deepEqual(events(log), ['match_settle_failed'])
    assert.strictEqual(log.records[0]!.level, 'warn')
    // An idle pass: the failed requests wait out their backoff.
    await pass()
    // A pass in which another batch's requests settle.
    await operatorLots(fixture, '1N4148W-7-F')
    await pass()
    // The failed requests fail again: still one warning.
    await dueNow(fixture)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed'])

    failBatch = undefined
    await dueNow(fixture)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed', 'match_settle_recovered'])
    assert.strictEqual(log.records[1]!.settled, 2)
    assert.strictEqual(log.records[1]!.superseded, 0)
  })

  test('a failed request another sweep settles between passes clears the settle run', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    await operatorLots(fixture, MPN)
    const { pass } = matchSweepRuns(
      fixture.api.pool,
      fixture.config,
      async () => {
        throw new Error('search_failed')
      },
      { clock: systemClock },
    )
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed'])
    await dueNow(fixture)
    await settleMatch(fixture, reader)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed', 'match_settle_recovered'])
    assert.deepEqual([log.records[1]!.settled, log.records[1]!.superseded], [2, 0])
  })

  test('a failed request a newer one replaced between passes counts as superseded', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    const { pass } = matchSweepRuns(
      fixture.api.pool,
      fixture.config,
      async () => {
        throw new Error('search_failed')
      },
      { clock: systemClock },
    )
    await pass()
    // A newer check replaces lot A's failed request; another sweep discards it and settles the rest.
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await dueNow(fixture)
    await settleMatch(fixture, reader)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed', 'match_settle_recovered'])
    assert.deepEqual([log.records[1]!.settled, log.records[1]!.superseded], [1, 1])
  })

  test('a failed drift scan recovers on the next pass that scans an empty queue', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    let down = true
    const pool = faultyPool(fixture.api.pool, () => down)
    const { pass } = matchSweepRuns(
      pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, reader),
      { clock: systemClock },
    )
    await pass()
    await pass()
    assert.deepEqual(events(log), ['match_scan_failed'])
    assert.strictEqual(
      (log.records[0]!.error as { cause?: { message?: string } }).cause?.message,
      'database unreachable',
    )
    down = false
    await pass()
    assert.deepEqual(events(log), ['match_scan_failed', 'match_scan_recovered'])
  })

  test('settlement reports each request as it happens, and a failed backoff keeps the original as its cause', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const failing = await operatorLots(fixture, MPN)
    await operatorLots(fixture, '1N4148W-7-F')
    const search: MatchSearch = async (request) => {
      if (request.batch_id === failing.capture.batch.id) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    const outcomes: MatchOutcome[] = []
    await expect(
      settlePendingSearches(fixture.api.pool, fixture.config, search, undefined, (outcome) =>
        outcomes.push(outcome),
      ),
    ).rejects.toThrow(/search_failed/)
    assert.deepEqual(outcomes.map((outcome) => outcome.kind).sort(), [
      'failed',
      'failed',
      'settled',
      'settled',
    ])
    for (const outcome of outcomes) {
      assert.match(outcome.lotId, /^[0-9a-f-]{36}$/)
      assert.match(outcome.generation, /^\d+$/)
    }

    // A pass that settles everything still returns its array.
    await dueNow(fixture)
    const settled = await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, reader),
    )
    assert.ok(Array.isArray(settled))

    // A failing backoff save: the original failure stays in the cause, and the sweep keeps the key.
    await fixture.http(`/batches/${failing.capture.batch.id}/match/checks`, {
      lot_ids: [failing.a.id],
    })
    let deferFails = true
    let searchFails = true
    const deferDown = faultyPool(
      fixture.api.pool,
      (sql) => deferFails && sql.includes('attempts=attempts+1'),
    )
    const flaky: MatchSearch = async (request) => {
      if (searchFails) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    const error = await settlePendingSearches(deferDown, fixture.config, flaky).then(
      () => assert.fail('expected a failure'),
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof MatchDeferFailed)
    const cause = error.cause as AggregateError
    assert.deepEqual(
      cause.errors.map((inner: Error) => inner.message),
      ['search_failed', 'database unreachable'],
    )

    const log = sweepLog(t)
    const { pass } = matchSweepRuns(deferDown, fixture.config, flaky, {
      clock: systemClock,
    })
    await pass()
    // The settle failure keeps its key; the failed save is a database failure, in the scan run.
    assert.deepEqual(events(log), ['match_settle_failed', 'match_scan_failed'])
    assert.strictEqual((log.records[1]!.error as { type?: string }).type, 'MatchDeferFailed')
    deferFails = false
    searchFails = false
    await pass()
    assert.deepEqual(events(log), [
      'match_settle_failed',
      'match_scan_failed',
      'match_scan_recovered',
      'match_settle_recovered',
    ])
  })
})
