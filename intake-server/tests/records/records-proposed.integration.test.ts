import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type {
  BatchMatchDto,
  BatchRecordsDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  ManualPreviewDto,
  ProcessingInputV7Dto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { transaction } from '#/db/database.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { running } from '#test/support/stage-sessions.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { inventoryFake, type MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { batchReaders, formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { manualFixture } from '#test/support/manual.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'
import type { Batch } from '#test/support/field-figures.ts'
import { problem, resolve, sessionIssues, shownFlags, suggestion } from '#test/support/lot-flags.ts'
import { tools as batchTools } from '#test/support/stage-outputs.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { pinnedValidationRefusal } from '#/processing/match/validation.service.ts'

useSystemClock()

describe('records-proposed', () => {
  /** A reel whose note names its MPN and maker, which Research's amendment merges. */
  const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'
  const UNKNOWN = 'Reel TK-0000'

  async function fakeReader(t: TestContext, fixture: Fixture, records: MatchFakeRecords = {}) {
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
    return matchReader({
      matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
      read: (operation) => transport.read(binding, operation),
      targetContextId: fixture.config.targetContextId,
    })
  }

  async function snapshot(fixture: Fixture, batchId: string) {
    return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  }

  async function matchOf(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }

  const revisionOf = (match: BatchMatchDto, lotId: string) =>
    match.lots.find((lot) => lot.lot_id === lotId)!

  async function records(fixture: Fixture, batchId: string): Promise<BatchRecordsDto> {
    const read = recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: fixture.config.targetContextId,
      },
      fixture.config,
      false,
    )
    return read(batchId)
  }

  async function edit(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
    const before = await snapshot(fixture, batchId)
    const saved = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change,
    })
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
  }

  /** The Capture binding Match recorded for a lot, and whether Capture's now differs from it. */
  async function matchBinding(fixture: Fixture, lotId: string) {
    const rows = await fixture.db.pool.query<{
      binding: { part_subject_id: string | null; part_pk: string | null }
      drifted: boolean
    }>(
      `SELECT binding, processing_match_binding(lot_id) IS DISTINCT FROM binding AS drifted
     FROM processing_match WHERE lot_id=$1`,
      [lotId],
    )
    return { ...rows.rows[0].binding, drifted: rows.rows[0].drifted }
  }

  /** What a lot's Match row and stage work are: confirming its own Part changes neither. */
  async function lotWork(fixture: Fixture, lotId: string) {
    const match = await fixture.db.pool.query(
      `SELECT search_generation::text, settled_generation::text, outcome_revision::text,
       identity_revision::text, state, binding FROM processing_match WHERE lot_id=$1`,
      [lotId],
    )
    const jobs = await fixture.db.pool.query(
      `SELECT j.stage, j.state, j.current_attempt_id,
       (SELECT count(*)::int FROM processing_attempt a WHERE a.job_id=j.id) AS attempts
     FROM processing_job j WHERE j.subject_id=$1 ORDER BY j.stage`,
      [lotId],
    )
    return { match: match.rows[0], jobs: jobs.rows }
  }

  /** Observations of a category and a manufacturer, as a Part spec needs. */
  async function observeCompany(fixture: Fixture, batchId: string) {
    const company = randomUUID()
    const category = randomUUID()
    const context = fixture.config.targetContextId
    for (const [id, model, pk, label, mapping] of [
      [category, 'category', '81', 'Diodes', { kind: 'category' }],
      [
        company,
        'company',
        '61',
        'Diodes Inc.',
        { kind: 'company', manufacturer: true, supplier: false },
      ],
    ] as const) {
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)`,
        [id, batchId, fixture.config.targetId, context, model, pk, label, mapping],
      )
    }
    const ref = (id: string, model: 'category' | 'company', pk: string) => ({
      observation_id: id,
      target_context_id: context,
      model,
      pk,
    })
    return { category: ref(category, 'category', '81'), company: ref(company, 'company', '61') }
  }

  /**
   * A `/3` manual fixture, with media and Match, shaped as the lot pipeline's fixture so the Examine
   * lead can form agent-made lots on it; Review, Prepare and Approve are its real routes.
   */
  async function pipelineFixture(records: MatchFakeRecords) {
    const manual = await manualFixture({ media: true, stage: true, sessions: true })
    await manual.fake.seedMatch(records)
    const fixture = {
      db: manual.db,
      identity: manual.identity,
      api: manual.api,
      runner: manual.processingRunner!,
      writer: manual.writer!,
      config: manual.config,
      http: manual.http,
      async seedCapture() {
        const created = await manual.http('/batches', { title: 'Reels', note: 'Two reels.' })
        assert.strictEqual(created.status, 201, JSON.stringify(created.value))
        return { batch: created.value as CaptureSnapshotDto }
      },
      dispose: () => manual.dispose(),
    } as unknown as Fixture
    return { manual, fixture }
  }

  /**
   * Gives a lot adding stock to an image-less Part what preparation needs: an exact quantity,
   * location 44 and a confirmed Part photo and stock photo.
   */
  async function readyToPrepare(
    fixture: Fixture,
    manual: Awaited<ReturnType<typeof manualFixture>>,
    batchId: string,
    lotId: string,
  ) {
    const located = await fixture.http(`/batches/${batchId}/observations`, {
      model: 'location',
      pk: '44',
    })
    assert.strictEqual(located.status, 201, JSON.stringify(located.value))
    const observed = located.value as CaptureObservationDto
    await edit(fixture, batchId, {
      kind: 'lot',
      id: lotId,
      quantity: { mode: 'set', value: '20' },
      location: {
        mode: 'set',
        value: {
          observation_id: observed.id,
          target_context_id: observed.target_context_id,
          model: 'location',
          pk: '44',
        },
      },
    })
    const [partImage, stockImage] = await crops(manual, batchId, lotId, 2)
    await confirmImages(manual, batchId, lotId, partImage, [stockImage])
  }

  /** Reviews and prepares the lots through the real routes, returning the response. */
  async function prepareLots(fixture: Fixture, batchId: string, lotIds: string[]) {
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: lotIds,
    }
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
    assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
    return prepared.value as
      | { status: 'prepared'; preparation: ManualPreviewDto }
      | { status: 'blocked'; issues: { code: string; lot_id: string | null }[] }
  }

  async function preparedLots(fixture: Fixture, batchId: string, lotIds: string[]) {
    const result = await prepareLots(fixture, batchId, lotIds)
    assert.strictEqual(result.status, 'prepared', JSON.stringify(result))
    return (result as { preparation: ManualPreviewDto }).preparation
  }

  function approve(fixture: Fixture, preview: ManualPreviewDto) {
    return fixture.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })
  }

  /** InvenTree's 1N4148W-7-F, with no image and stock in location 44. */
  const DIODE_3104: MatchFakeRecords = {
    categories: [{ pk: 90, name: 'Diodes' }],
    parts: [{ pk: 3104, name: '1N4148W-7-F', category: 90 }],
    manufacturerParts: [
      {
        pk: 5104,
        part: 3104,
        manufacturer: 61,
        manufacturer_name: 'Diodes Inc.',
        mpn: '1N4148W-7-F',
      },
    ],
    stock: [{ pk: 7201, part: 3104, quantity: '20', location: 44 }],
  }

  test('an Examine identity made stale by the operator’s correction of its observation blocks pass 3 and approval for the old Part', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture(DIODE_3104)
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    // The operator adds the reel's stock to 3104, which Match found under its MPN.
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await readyToPrepare(fixture, manual, batchId, reel.id)
    const preview = await preparedLots(fixture, batchId, [reel.id])
    assert.deepEqual(
      preview.effects.map((effect) => effect.part_id),
      ['3104'],
    )
    const before = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!

    // The operator corrects the reel's label observation to another MPN; Part 3104 stays chosen.
    const current = await snapshot(fixture, batchId)
    const label = current.evidence_observations!.find((item) => item.lot_id === reel.id)!
    // The operator's reading carries no level.
    const { confidence: _level, ...read } = label.readings
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: label.id,
      evidence_version_id: label.evidence_version_id,
      region: label.region,
      readings: { ...read, markings: ['1N4148WS-7-F'] },
    })
    // Match's pins still read as the lot's: only the identity's evidence moved.
    const after = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(after.generation, before.generation)
    assert.strictEqual(after.identity_revision, before.identity_revision)
    // The read keeps what Match found as history, but offers nothing to act on for the old Part
    // until the identity is current again: no target, merged identity or label suggestion.
    assert.strictEqual(before.target?.part_pk, '3104')
    assert.ok(before.merged?.length)
    assert.strictEqual(after.target, undefined)
    assert.strictEqual(after.merged, undefined)
    assert.strictEqual(after.label_suggestion, undefined)
    assert.deepEqual(
      after.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['3104'],
    )
    const offered = (await records(fixture, batchId)).records
    assert.strictEqual(
      offered.some((record) => record.match_target?.part_pk === '3104'),
      false,
    )
    assert.strictEqual(
      offered.some((record) => record.key.startsWith('location:proposed:')),
      false,
    )

    // The check publication and approval make on the validation's pins refuses the stale identity.
    const recorded = await fixture.db.pool.query<{
      search_generation: string
      identity_revision: string
      outcome_revision: string
    }>(
      `SELECT search_generation::text, identity_revision::text, outcome_revision::text
     FROM manual_match_validation WHERE lot_id=$1`,
      [reel.id],
    )
    const pin = recorded.rows[0]
    assert.strictEqual(
      await transaction(fixture.db.pool, (client) =>
        pinnedValidationRefusal(client, reel.id, {
          generation: BigInt(pin.search_generation),
          identityRevision: BigInt(pin.identity_revision),
          outcomeRevision: BigInt(pin.outcome_revision),
        }),
      ),
      'match_identity_stale',
    )
    // The edit changed the lot's facts, so the old preparation is refused anyway; reviewed again,
    // a fresh preparation is blocked without validating.
    const refused = await approve(fixture, preview)
    assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
    const again = await prepareLots(fixture, batchId, [reel.id])
    assert.strictEqual(again.status, 'blocked', JSON.stringify(again))
    assert.deepEqual(
      (again as { issues: { code: string }[] }).issues.map((issue) => issue.code),
      ['match_identity_stale'],
    )
  })

  /** Publish a weak identifier through the lot's active Research session and its normal note writer. */
  async function publishBatchCode(
    batch: Pick<Awaited<ReturnType<typeof formedBatch>>, 'fixture' | 'successors'>,
    lotId: string,
    {
      fields = ['identity'],
      values = () => ({}),
    }: { fields?: string[]; values?: (source: object) => object } = {},
  ) {
    const { fixture } = batch
    const research = (await batch.successors(lotId)).find((job) => job.stage === 'research')
    assert.ok(research, 'expected the worker to claim the lot for Research')
    const input = decodeSessionInput(
      research.input_bytes,
      research.input_digest,
    ) as ProcessingInputV7Dto
    const note = evidenceNotes(input.notes, input.batch_id)[0]
    const source = {
      kind: 'note',
      note_id: note.id,
      text_sha256: sha256(Buffer.from(note.text)).toString('hex'),
    }
    const token = await running(fixture, research.attempt_id)
    const tools = sessionTools({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
      imageBudget: new Map(),
      deliveredMedia: new Map(),
      figurePreviewWaitMs: 0,
    })
    const inbox = (await tools.read_inbox(token, { after_seq: '0' })) as {
      result: { read_token?: string }
    }
    // A session started afresh under the decision has nothing to acknowledge.
    if (inbox.result.read_token) {
      await tools.read_inbox(token, { after_seq: '0', read_token: inbox.result.read_token })
    }
    const proposed = (await tools.propose(token, {
      proposal: {
        schema_version: 'research/1',
        subject_id: lotId,
        summary: 'Packet batch code.',
        sources: [source],
        relies_on: {
          fields,
          sources: [
            source,
            ...input.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
          ],
        },
        match_notes: [
          {
            kind: 'alias',
            text: 'Packet batch code',
            key: { kind: 'batch_code', value: 'LOT-A17' },
          },
        ],
        ...values(source),
      },
    })) as { result: { ok: boolean; id: string } }
    assert.strictEqual(proposed.result.ok, true, JSON.stringify(proposed.result))
    return proposed.result.id
  }

  test('a problem or a blocking question raised after preparation refuses its approval until it is settled', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture(DIODE_3104)
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = (await batch.successors(reel.id)).find((job) => job.stage === 'research')!
    await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await readyToPrepare(fixture, manual, batchId, reel.id)
    const session = batchTools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const flagOf = async (args: object) => {
      const output = (await session.flag(lead, args)).result
      assert.ok(output.ok && output.flag, JSON.stringify(output))
      return output.flag
    }
    const preview = await preparedLots(fixture, batchId, [reel.id])
    const refusal = async () => {
      const refused = await approve(fixture, preview)
      return [refused.status, (refused.value as { code: string }).code]
    }

    // A suggestion leaves the preparation as it was; a problem and a blocking question don't.
    await flagOf(suggestion(reel.id))
    const trouble = await flagOf(problem(reel.id))
    assert.deepEqual(await refusal(), [409, 'agent_problem_open'])
    const again = await fixture.http(`/batches/${batchId}/preparations`, {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: [reel.id],
    })
    assert.strictEqual(again.status, 200, JSON.stringify(again.value))
    const blocked = again.value as { status: string; issues: { code: string }[] }
    assert.strictEqual(blocked.status, 'blocked')
    assert.deepEqual(
      blocked.issues.map((issue) => issue.code),
      ['agent_problem_open'],
    )
    await flagOf({ withdraw: trouble.id })

    const asked = await session.ask(lead, {
      schema_version: 'bench-intake-question/2',
      subject_id: reel.id,
      reason: 'The reel looks opened.',
      fields: ['research'],
      title: 'Is it unused?',
      steps: [
        { id: 'state', prompt: 'Is it unused?', assumption: 'Unused.', answer: { kind: 'text' } },
      ],
      blocks_approval: true,
    })
    assert.ok(asked.result.ok, JSON.stringify(asked.result))
    assert.deepEqual(await refusal(), [409, 'question_unanswered'])
    // Its session is replaced, which closes the question; the plan never changed.
    await transaction(fixture.db.pool, (client) => supersedeJobAttempts(client, batch.leadJob))
    const approved = await approve(fixture, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })

  /** A batch with no photos, so no Examine lead: Match cleared a lot the operator identified. */
  async function leadlessLot() {
    const { manual, fixture } = await pipelineFixture({})
    const capture = await manual.seedCapture()
    const batchId = capture.batch.id
    const observe = async <M extends 'category' | 'company'>(model: M, pk: string) => {
      const observed = await fixture.http(`/batches/${batchId}/observations`, { model, pk })
      assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
      const { id, target_context_id } = observed.value as CaptureObservationDto
      return { observation_id: id, target_context_id, model, pk }
    }
    const spec = {
      name: 'RC0603FR-0710KL',
      category: await observe('category', '81'),
      parameters: [],
      manufacturer: { company: await observe('company', '61'), mpn: 'RC0603FR-0710KL' },
      supplier: null,
      tags: [],
    }
    await capture.edit({ kind: 'part', id: capture.partId, choice: { mode: 'create', spec } })
    await settleMatch(fixture, manual.matchReader)
    const [partImage, stockImage] = await crops(manual, batchId, capture.a.id, 2)
    await confirmImages(manual, batchId, capture.a.id, partImage, [stockImage])
    return { manual, fixture, batchId, lotId: capture.a.id }
  }

  test('in a batch with no Examine lead, a problem and a blocking question hold approval until settled', async (t) => {
    const { manual, fixture, batchId, lotId } = await leadlessLot()
    testCleanup(t).after(() => manual.dispose())
    const jobs = await fixture.db.pool.query<{ stage: string; lot_id: string; attempt: string }>(
      'SELECT stage, subject_id AS lot_id, current_attempt_id AS attempt FROM processing_job',
    )
    assert.notInclude(
      jobs.rows.map((job) => job.stage),
      'examine',
    )
    const research = jobs.rows.find((job) => job.stage === 'research' && job.lot_id === lotId)!
    const token = await running(fixture, research.attempt)
    const batch = { fixture, batchId, store: manual.store } as unknown as Batch
    const session = batchTools(batch)
    const preview = await preparedLots(fixture, batchId, [lotId])

    /** What approving the preparation, reviewing the lot and preparing it again are refused for. */
    const refusals = async () => {
      const scope = {
        expected_batch_revision: (await snapshot(fixture, batchId)).revision,
        selected_lot_ids: [lotId],
      }
      const approval = await approve(fixture, preview)
      const review = await fixture.http(`/batches/${batchId}/reviews`, scope)
      const again = (await fixture.http(`/batches/${batchId}/preparations`, scope)).value as {
        issues?: { code: string }[]
      }
      return [
        ...[approval, review].map((refused) => (refused.value as { code?: string }).code),
        ...(again.issues ?? []).map((issue) => issue.code),
      ]
    }

    const idea = (await session.flag(token, suggestion(lotId))).result
    assert.ok(idea.ok, JSON.stringify(idea))
    assert.deepEqual(await sessionIssues(batch, lotId), [])
    const trouble = (await session.flag(token, problem(lotId))).result
    assert.ok(trouble.ok && trouble.flag, JSON.stringify(trouble))
    assert.deepEqual(await sessionIssues(batch, lotId), ['agent_problem_open'])
    assert.deepEqual(await refusals(), Array(3).fill('agent_problem_open'))
    assert.deepEqual(
      (await shownFlags(batch)).map((flag) => flag.kind),
      ['suggestion', 'problem'],
    )
    const settled = await resolve(batch, trouble.flag.id, { reason: 'Counted again.' })
    assert.strictEqual(settled.status, 200, JSON.stringify(settled.value))
    assert.deepEqual(await sessionIssues(batch, lotId), [])

    const asked = (
      await session.ask(token, {
        schema_version: 'bench-intake-question/2',
        subject_id: lotId,
        reason: 'The packet looks opened.',
        fields: ['research'],
        title: 'Is it unused?',
        steps: [
          { id: 'state', prompt: 'Is it unused?', assumption: 'Unused.', answer: { kind: 'text' } },
        ],
        blocks_approval: true,
      })
    ).result
    assert.ok(asked.ok, JSON.stringify(asked))
    assert.deepEqual(await refusals(), Array(3).fill('question_unanswered'))
    const processing = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    const question = processing.jobs
      .flatMap((job) => job.questions)
      .find((item) => item.state === 'open')!
    assert.isTrue(question.blocks_approval, 'the Processing read shows it as holding approval')
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: question.revision,
      expected_capture_revision: (await snapshot(fixture, batchId)).revision,
      attempt_id: question.attempt_id,
      input_sha256: question.input_sha256,
      steps: [{ step_id: 'state', value: { kind: 'text', text: 'Unused.' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    // The suggestion is still open and holds nothing. An answer is a Capture edit, so the lot is
    // prepared again.
    const approved = await approve(fixture, await preparedLots(fixture, batchId, [lotId]))
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })

  test('in a batch with no Examine lead, the plan creates the Part with the values Records shows as accepted', async (t) => {
    const { manual, fixture, batchId, lotId } = await leadlessLot()
    testCleanup(t).after(() => manual.dispose())
    const description = '10k resistor, 0603, 1%'
    // A draft Part two lots share takes no value until the operator confirms it.
    const shared = (await snapshot(fixture, batchId)).lots.find((lot) => lot.id !== lotId)!
    await edit(fixture, batchId, {
      kind: 'lot_exclusion',
      lot_id: shared.id,
      reason: 'Another day',
    })
    await publishBatchCode({ fixture, ...batchReaders(fixture, batchId) }, lotId, {
      values: (source) => ({
        match_notes: undefined,
        description: { text: description, sources: [source], confidence: 'high' },
      }),
    })

    const shown = (await records(fixture, batchId)).records
      .find((record) => record.type === 'part')
      ?.fields.find((field) => field.name === 'description')
    assert.ok(shown?.origin.kind === 'step', JSON.stringify(shown))
    assert.deepEqual([shown.value, shown.origin.used], [description, 'accepted'])
    const preview = await preparedLots(fixture, batchId, [lotId])
    const stored = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
      'SELECT plan_bytes FROM manual_preparation WHERE id=$1',
      [preview.id],
    )
    const { effects } = JSON.parse(stored.rows[0].plan_bytes.toString('utf8')) as {
      effects: { kind: string; input: { description?: string } }[]
    }
    const created = effects.filter((effect) => effect.kind === 'create_part')
    assert.deepEqual(
      created.map((effect) => effect.input.description),
      [description],
    )
    // Approval works the plan out again, so it reads the values too.
    const approved = await approve(fixture, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })

  test('a noted research/1 made stale by a quantity edit leaves the lot to prepare, without the values it gave', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({
      ...DIODE_3104,
      categoryParameters: [{ pk: 311, category: 90, template: 201 }],
    })
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = (await batch.successors(reel.id)).find((job) => job.stage === 'research')!
    await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await settleMatch(fixture, manual.matchReader)
    await readyToPrepare(fixture, manual, batchId, reel.id)

    const observed = await fixture.http(`/batches/${batchId}/observations`, {
      model: 'parameter_template',
      pk: '201',
    })
    assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
    const template = observed.value as CaptureObservationDto

    // Gaps-mode Research gives the missing parameter and a search key, naming the quantity.
    const noted = await publishBatchCode(batch, reel.id, {
      fields: ['identity', 'quantity'],
      values: (source) => ({
        parameters: [
          {
            name: 'Reverse voltage',
            value: '100 V',
            template: {
              observation_id: template.id,
              target_context_id: template.target_context_id,
              model: 'parameter_template',
              pk: template.pk,
            },
            category_mapping: null,
            sources: [source],
            confidence: 'high',
          },
        ],
      }),
    })
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, manual.matchReader), ['keep'])
    await edit(fixture, batchId, {
      kind: 'confirm_fill',
      lot_id: reel.id,
      part_pk: '3104',
      template_pk: '201',
      value: '100 V',
      source: { kind: 'proposal', proposal_id: noted },
      base: null,
    })
    /** The prepared plan's fills, and whether any of it names Research's value. */
    const planned = async () => {
      const preview = await preparedLots(fixture, batchId, [reel.id])
      const stored = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
        'SELECT plan_bytes FROM manual_preparation WHERE id=$1',
        [preview.id],
      )
      const text = stored.rows[0].plan_bytes.toString('utf8')
      const { gapsFills } = JSON.parse(text) as { gapsFills: { value: string }[] }
      return { fills: gapsFills.map((fill) => fill.value), named: text.includes('100 V') }
    }
    assert.deepEqual(await planned(), { fills: ['100 V'], named: true })

    await edit(fixture, batchId, {
      kind: 'lot',
      id: reel.id,
      quantity: { mode: 'set', value: '25' },
    })
    const stale = await fixture.db.pool.query(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [noted],
    )
    assert.deepEqual(stale.rows, [{ reason: 'operator_correction' }])
    assert.deepEqual(revisionOf(await matchOf(fixture, batchId), reel.id).identity.notes, [noted])
    assert.deepEqual(await planned(), { fills: [], named: false })
  })

  test('an MPN with a drafted manufacturer is the operator’s correction, searched with the drafted name', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({})
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const refs = await observeCompany(fixture, batchId)
    const maker = randomUUID()
    await edit(fixture, batchId, {
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: maker, kind: 'manufacturer', value: { name: 'Diodes Zetex' } }],
    })
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148WS-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: { draft_id: maker, kind: 'manufacturer' }, mpn: '1N4148WS-7-F' },
        supplier: null,
        tags: [],
      },
    })
    await settleMatch(fixture, manual.matchReader)
    const corrected = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(corrected.identity.kind, 'operator')
    assert.isTrue(
      corrected.keys.some(
        (key) =>
          key.kind === 'mpn' && key.mpn === '1N4148WS-7-F' && key.manufacturer === 'Diodes Zetex',
      ),
      JSON.stringify(corrected.keys),
    )
  })

  test('removing the last identifier an operator correction rests on lapses it and holds preparation for a fresh search', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({})
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const refs = await observeCompany(fixture, batchId)
    const spec = (manufacturer: unknown) => ({
      name: '1N4148WS-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer,
      supplier: null,
      tags: [],
    })
    // The operator's draft names another MPN: the identity becomes the operator's correction.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id],
      spec: spec({ company: refs.company, mpn: '1N4148WS-7-F' }),
    })
    await settleMatch(fixture, manual.matchReader)
    const corrected = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(corrected.identity.kind, 'operator')
    assert.strictEqual(corrected.state, 'clear')

    // Then removes the draft's manufacturer, the correction's last confirmed identifier.
    const draft = (await snapshot(fixture, batchId)).lots.find(
      (lot) => lot.id === reel.id,
    )!.part_subject_id!
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft,
      choice: { mode: 'create', spec: spec(null) },
    })
    // The correction lapses: the identity moves to a new revision that no longer searches the
    // corrected MPN (Examine's, or nothing while Examine has no current identity).
    const reverted = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(
      BigInt(reverted.identity_revision!) > BigInt(corrected.identity_revision!),
      true,
    )
    assert.strictEqual(
      reverted.keys.some((key) => key.kind === 'mpn' && key.mpn === '1N4148WS-7-F'),
      false,
    )
    assert.strictEqual(reverted.state, 'searching')
    assert.strictEqual(reverted.target, undefined)
    // Review and approval can't use the corrected outcome: preparation waits for the new search.
    await readyToPrepare(fixture, manual, batchId, reel.id)
    const blocked = await prepareLots(fixture, batchId, [reel.id])
    assert.strictEqual(blocked.status, 'blocked', JSON.stringify(blocked))
    assert.deepEqual(
      (blocked as { issues: { code: string }[] }).issues.map((issue) => issue.code),
      ['match_search_pending'],
    )
    await settleMatch(fixture, manual.matchReader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const choice = revisionOf(await matchOf(fixture, batchId), reel.id)
    await publishBatchCode(batch, reel.id)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const noted = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.deepEqual(noted.outcome, choice.outcome)
    assert.strictEqual(noted.state, 'decided')
    assert.ok(noted.keys.some((key) => key.kind === 'batch_code'))
    await edit(fixture, batchId, { kind: 'lot', id: reel.id, label: 'Relabelled packet' })
    const unchanged = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.strictEqual(unchanged.identity_revision, noted.identity_revision)
    assert.strictEqual(unchanged.generation, noted.generation)
  })

  test('confirming a different MPN on a shared Part corrects each lot’s identity, searches again, and its approval adds stock to the Part it found', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({
      // InvenTree holds the confirmed part, with no image, so the new search finds it.
      categories: [{ pk: 90, name: 'Diodes' }],
      parts: [{ pk: 3104, name: '1N4148WS-7-F', category: 90 }],
      manufacturerParts: [
        {
          pk: 5104,
          part: 3104,
          manufacturer: 61,
          manufacturer_name: 'Diodes Inc.',
          mpn: '1N4148WS-7-F',
        },
      ],
      stock: [{ pk: 7201, part: 3104, quantity: '20', location: 44 }],
    })
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: `${REEL}; ${UNKNOWN}`,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reader = manual.matchReader
    const lots = (await snapshot(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
    const reel = lots.find((lot) => lot.label.includes('tk-1n4148'))!
    const other = lots.find((lot) => lot.id !== reel.id)!

    // Research identifies the reel; its amendment merges 1N4148W-7-F into the identity.
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      `SELECT j.current_attempt_id AS attempt_id FROM processing_job j
     WHERE j.subject_id=$1 AND j.stage='research'`,
      [reel.id],
    )
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal),
      'failed',
    )
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, reader)

    const refs = await observeCompany(fixture, batchId)

    // Review proposes a Part for the reel, its MPN the merged identity's, from Research via Match.
    const proposed = (await records(fixture, batchId)).records.find(
      (record) => record.key === `part:proposed:${reel.id}`,
    )!
    const mpn = proposed.proposed_values?.find((value) => value.field === 'mpn')
    assert.strictEqual(mpn?.value, '1N4148W-7-F')
    assert.strictEqual(mpn?.step, 'research')
    assert.strictEqual(mpn?.via, 'match')

    const before = await matchOf(fixture, batchId)
    const reelBefore = revisionOf(before, reel.id)

    // The operator confirms one Part for both lots, with another MPN than the merged identity's.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id, other.id],
      spec: {
        name: '1N4148WS-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148WS-7-F' },
        supplier: null,
        tags: [],
      },
    })
    const shared = (await snapshot(fixture, batchId)).lots.filter((lot) =>
      [reel.id, other.id].includes(lot.id),
    )
    assert.strictEqual(new Set(shared.map((lot) => lot.part_subject_id)).size, 1)
    // Another MPN than the one Match searched rebinds the lots to the new draft.
    for (const lot of [reel, other]) {
      assert.strictEqual(
        (await matchBinding(fixture, lot.id)).part_subject_id,
        shared[0].part_subject_id,
      )
    }
    const corrected = await matchOf(fixture, batchId)
    for (const lot of [reel, other]) {
      const now = revisionOf(corrected, lot.id)
      assert.strictEqual(now.identity.kind, 'operator', lot.label)
      assert.strictEqual(now.state, 'searching', lot.label)
      assert.deepEqual(
        now.keys.filter((key) => key.kind === 'mpn'),
        [{ kind: 'mpn', mpn: '1N4148WS-7-F', manufacturer: 'Diodes Inc.', manufacturer_pk: '61' }],
      )
      assert.deepEqual(
        now.merged?.map((field) => [field.field, field.value, field.stage]),
        [
          ['mpn', '1N4148WS-7-F', 'operator'],
          ['manufacturer', 'Diodes Inc.', 'operator'],
        ],
      )
    }
    const reelNow = revisionOf(corrected, reel.id)
    assert.strictEqual(
      BigInt(reelNow.identity_revision!) > BigInt(reelBefore.identity_revision!),
      true,
    )
    assert.strictEqual(BigInt(reelNow.generation) > BigInt(reelBefore.generation), true)

    // The search runs after commit and resolves the outcome from the confirmed value.
    await settleMatch(fixture, reader)
    const settled = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.strictEqual(settled.state, 'question')
    assert.deepEqual(
      settled.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['3104'],
    )

    // Check again searches the confirmed value too, under the same identity revision.
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [reel.id] })
    assert.strictEqual(check.status, 202, JSON.stringify(check.value))
    const rechecked = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.strictEqual(rechecked.identity.kind, 'operator')
    assert.strictEqual(rechecked.identity_revision, settled.identity_revision)
    assert.strictEqual(
      rechecked.keys.some((key) => key.kind === 'mpn' && key.mpn === '1N4148WS-7-F'),
      true,
    )
    // The search's candidate keeps where its stock is; adding stock to it proposes that location.
    await settleMatch(fixture, reader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const candidate = revisionOf(await matchOf(fixture, batchId), reel.id).candidates[0]
    assert.deepEqual(candidate.kind === 'part' ? candidate.stock_locations : null, [{ pk: '44' }])
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const read = await records(fixture, batchId)
    assert.strictEqual(read.pipeline, 'match')
    const location = read.records.find((record) => record.key === 'location:proposed:44')
    assert.deepEqual(location?.location_proposal?.reasons, [
      { lot_id: reel.id, reason: 'from 1N4148WS-7-F’s existing stock', part_pk: '3104' },
    ])
    assert.strictEqual(
      location?.location_proposal?.target_context_id,
      fixture.config.targetContextId,
    )
    const target = read.records.find((record) => record.type === 'part' && record.match_target)
    assert.deepEqual(target?.match_target, {
      decision: 'add_stock',
      part_pk: '3104',
      name: '1N4148WS-7-F',
      lot_ids: [reel.id],
    })
    // The corrected lot is prepared again through the real routes, with the photos it needs.
    await readyToPrepare(fixture, manual, batchId, reel.id)
    const preview = await preparedLots(fixture, batchId, [reel.id])
    assert.deepEqual(
      preview.effects.map((effect) => [effect.lot_id, effect.part_id]),
      [[reel.id, '3104']],
    )
    const approved = await approve(fixture, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    // The approved plan's stock goes to the Part the corrected MPN found, which gets its image.
    const sealed = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
      `SELECT p.plan_bytes FROM manual_preparation p JOIN manual_approval a ON a.preparation_id=p.id
     WHERE p.id=$1`,
      [preview.id],
    )
    const plan = JSON.parse(sealed.rows[0].plan_bytes.toString('utf8')) as {
      operations: { contributionKey: string; part: string | null }[]
      partImages: { part: string | null }[]
    }
    assert.deepEqual(
      plan.operations.map((operation) => operation.part),
      ['3104'],
    )
    assert.deepEqual(
      plan.partImages.map((image) => image.part),
      ['3104'],
    )
  })

  test('confirming the merged identity’s own MPN records no correction', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    await settleMatch(fixture, reader)
    const refs = await observeCompany(fixture, batchId)
    const before = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148W-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148W-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: null,
        tags: [],
      },
    })
    // Confirming what the identity already says leaves Examine's identity current.
    const stale = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
      [before.identity.kind === 'examine' ? before.identity.proposal_id : null],
    )
    assert.strictEqual(stale.rowCount, 0)
    const after = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(after.identity.kind, 'examine')
    assert.strictEqual(after.identity_revision, before.identity_revision)
  })

  test('confirming a proposed Part with an identifier Match didn’t search corrects the identity and searches again', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    await settleMatch(fixture, reader)
    const refs = await observeCompany(fixture, batchId)
    const supplier = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
     VALUES ($1,$2,$3,$4,'company','62','Reel House',now(),$5)`,
      [
        supplier,
        batchId,
        fixture.config.targetId,
        fixture.config.targetContextId,
        { kind: 'company', manufacturer: false, supplier: true },
      ],
    )
    const before = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(before.state, 'clear')
    // The draft confirms the identity's own MPN and maker, and a supplier SKU Match never searched.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148W-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148W-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: {
          company: {
            observation_id: supplier,
            target_context_id: fixture.config.targetContextId,
            model: 'company',
            pk: '62',
          },
          sku: 'RH-1N4148W',
        },
        tags: [],
      },
    })
    // It changes the keys Match searches: the binding moves to the draft and the operator's
    // identity is searched with the SKU, so pass 3 reruns the new keys.
    const after = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(after.identity.kind, 'operator')
    assert.strictEqual(BigInt(after.identity_revision!) > BigInt(before.identity_revision!), true)
    assert.strictEqual(after.state, 'searching')
    assert.strictEqual(
      after.keys.some((key) => key.kind === 'sku' && key.sku === 'RH-1N4148W'),
      true,
    )
    assert.notStrictEqual((await matchBinding(fixture, reel.id)).part_subject_id, null)
  })

  test('confirming a lot’s own proposed Part keeps its Match binding; another MPN, another Part or someone else’s draft rebinds', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: `${REEL}; ${UNKNOWN}`,
    })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const lots = (await snapshot(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
    const reel = lots.find((lot) => lot.label.includes('tk-1n4148'))!
    const other = lots.find((lot) => lot.id !== reel.id)!
    const researchAttempt = async () => {
      const rows = await fixture.db.pool.query<{ attempt_id: string }>(
        "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
        [reel.id],
      )
      return rows.rows[0].attempt_id
    }
    // Research identifies the reel; once its keys clear, it researches the reel in full.
    await runSessionTurn(batch.deps, await researchAttempt(), new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, reader)
    await wakePendingSessions(fixture.runner.pool, fixture.config, {
      getWorkflow: async () => ({ status: 'SUCCESS' }),
      enqueue: async () => undefined,
    } as never)
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, await researchAttempt(), new AbortController().signal),
      'failed',
    )
    await settleMatch(fixture, reader)
    const published = await fixture.db.pool.query<{ proposal_id: string }>(
      'SELECT proposal_id FROM processing_proposal_match WHERE lot_id=$1',
      [reel.id],
    )
    assert.ok(published.rows.length > 0, 'Research published under the reel’s binding')
    const proposalIds = published.rows.map((row) => row.proposal_id)
    const stale = async () => {
      const facts = await transaction(fixture.db.pool, (client) =>
        proposalCurrentnessFacts(client, batchId, proposalIds),
      )
      return proposalIds.map((id) => facts.get(id)?.stale ?? null)
    }
    assert.deepEqual(
      await stale(),
      proposalIds.map(() => null),
    )

    // The operator confirms the reel's proposed Part with the identifiers Match searched.
    const refs = await observeCompany(fixture, batchId)
    const before = await lotWork(fixture, reel.id)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148W-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148W-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: null,
        tags: [],
      },
    })
    const draft = (await snapshot(fixture, batchId)).lots.find(
      (lot) => lot.id === reel.id,
    )!.part_subject_id!
    assert.ok(draft)
    // The binding counts as the same: nothing is searched or requeued, and Research's work stays
    // current.
    assert.strictEqual((await matchBinding(fixture, reel.id)).drifted, false)
    assert.deepEqual((await requestDriftedSearches(fixture.api.pool, fixture.config)).searched, [])
    assert.deepEqual(await lotWork(fixture, reel.id), before)
    assert.deepEqual(
      await stale(),
      proposalIds.map(() => null),
    )
    assert.notStrictEqual(
      (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!.state,
      'searching',
    )

    // Another lot moved onto that draft is bound to it, not as a lot with no Part: the draft's
    // identifiers, which its own search never used, correct its identity and it is searched again.
    assert.strictEqual((await matchBinding(fixture, other.id)).drifted, false)
    const otherBefore = await lotWork(fixture, other.id)
    await edit(fixture, batchId, { kind: 'lot', id: other.id, part_subject_id: draft })
    assert.strictEqual((await matchBinding(fixture, other.id)).part_subject_id, draft)
    const moved = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === other.id)!
    assert.strictEqual(moved.state, 'searching')
    assert.strictEqual(moved.identity.kind, 'operator')
    assert.strictEqual(BigInt(moved.generation) > BigInt(otherBefore.match.search_generation), true)
    await settleMatch(fixture, reader)
    // The reel's own binding still holds.
    assert.strictEqual((await matchBinding(fixture, reel.id)).drifted, false)
    assert.strictEqual(
      (await lotWork(fixture, reel.id)).match.search_generation,
      before.match.search_generation,
    )

    // Changing the draft's MPN changes its identifiers: the reel is rebound and searched again.
    const spec = (mpn: string) => ({
      name: '1N4148W-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer: { company: refs.company, mpn },
      supplier: null,
      tags: [],
    })
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft,
      choice: { mode: 'create', spec: spec('1N4148WS-7-F') },
    })
    const changed = await lotWork(fixture, reel.id)
    assert.strictEqual(
      BigInt(changed.match.search_generation) > BigInt(before.match.search_generation),
      true,
    )
    assert.strictEqual((await matchBinding(fixture, reel.id)).part_subject_id, draft)
    assert.ok((await stale()).every((reason) => reason !== null))
    await settleMatch(fixture, reader)

    // Choosing an existing Part for it is another Part: rebound and searched again.
    const part = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at)
     VALUES ($1,$2,$3,$4,'part','3104','1N4148WS-7-F',now())`,
      [part, batchId, fixture.config.targetId, fixture.config.targetContextId],
    )
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft,
      choice: {
        mode: 'set',
        value: {
          observation_id: part,
          target_context_id: fixture.config.targetContextId,
          model: 'part',
          pk: '3104',
        },
      },
    })
    // Its stages wait for Match, which searches it once Examine identifies it again: choosing
    // another Part made its identity stale.
    assert.strictEqual((await matchBinding(fixture, reel.id)).drifted, true)
    await requestDriftedSearches(fixture.api.pool, fixture.config)
    const rebound = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(rebound.state, 'searching')
    assert.deepEqual([...rebound.waits].sort(), ['images', 'research'])
  })

  test('a proposed location absent from Capture is retained through a scoped read, and refused after a context change', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const context = fixture.config.targetContextId
      const observed = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '44',
        target_context_id: context,
      })
      assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
      const location = observed.value as CaptureObservationDto
      assert.strictEqual(location.target_context_id, context)
      assert.strictEqual(location.label, 'Location 44')
      // A proposal made in another context is refused before any target read.
      const other = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '45',
        target_context_id: randomUUID(),
      })
      assert.strictEqual(other.status, 409, JSON.stringify(other.value))
      assert.strictEqual((other.value as { code: string }).code, 'target_context_changed')
      // Binding the lot is the operator's lot edit with that observation.
      const batch = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const lot = batch.lots[0]
      const bound = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: batch.revision,
        change: {
          kind: 'lot',
          id: lot.id,
          location: {
            mode: 'set',
            value: {
              observation_id: location.id,
              target_context_id: context,
              model: 'location',
              pk: '44',
            },
          },
        },
      })
      assert.strictEqual(bound.status, 200, JSON.stringify(bound.value))
      // Once the target context rotates, the proposal's context is no longer current: refused.
      const next = randomUUID()
      await fixture.db.pool.query('INSERT INTO target_context VALUES ($1,$2,2,$3)', [
        next,
        fixture.identity.target,
        Buffer.alloc(32, 1),
      ])
      await fixture.db.pool.query('UPDATE target SET current_context_id=$1 WHERE id=$2', [
        next,
        fixture.identity.target,
      ])
      const rotated = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '46',
        target_context_id: context,
      })
      assert.strictEqual(rotated.status, 409, JSON.stringify(rotated.value))
      assert.strictEqual((rotated.value as { code: string }).code, 'target_context_changed')
    } finally {
      await fixture.dispose()
    }
  })
})
