import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { CaptureObservationDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { transaction } from '#/db/database.ts'
import { running } from '#test/support/stage-sessions.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'
import type { Batch } from '#test/support/field-figures.ts'
import { problem, resolve, sessionIssues, shownFlags, suggestion } from '#test/support/lot-flags.ts'
import { tools as batchTools } from '#test/support/stage-outputs.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { pinnedValidationRefusal } from '#/processing/match/validation.service.ts'
import {
  REEL,
  snapshot,
  matchOf,
  revisionOf,
  records,
  edit,
  pipelineFixture,
  readyToPrepare,
  prepareLots,
  preparedLots,
  approve,
  publishBatchCode,
} from '#test/support/records-proposed.ts'

useSystemClock()

describe('what holds approval of proposed records', () => {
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
})
