import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import {
  lotStockSelections,
  validate,
  type BatchMatchDto,
  type FieldQuestionDto,
  type FieldQuestionsDto,
} from '@invimport/contracts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { approveContribution } from '#test/support/contribution-approval.ts'
import { formedBatch, settleClear, type Batch } from '#test/support/lot-pipeline.ts'
import {
  estimate,
  fieldFigureBatch,
  catalogue,
  temporaryStore,
} from '#test/support/field-figures.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { mediaRole, patternedPage, seedPages } from '#test/support/question-figures.ts'
import { sweepFigureRenders } from '#/media/figure-renders/figure-renders.service.ts'
import { replace } from '#test/support/continuation.ts'
import { lotInputOf, running } from '#test/support/stage-sessions.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { setSessionState } from '#/agents/session/session-transition.service.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { transaction } from '#/db/database.ts'
import { processingHeaderWork } from '#/header/processing.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { grantManual } from '#/review/grants.ts'
import { batchAgentState, lotAgentOutcomes } from './field-questions.service.ts'
import { applyPendingIdentityWork } from './match/identity-work.service.ts'
import { processingActivity } from './read.service.ts'
import { RESULT_PROJECTION_BYTES } from './model.ts'
import { batchResultBytes } from './reads.service.ts'
import { processingService } from './processing.service.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'
import { ledLot, facts } from '#test/support/lead-facts.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'

useSystemClock()

describe('field questions', () => {
  async function questionsOf(batch: Batch, lotId: string): Promise<FieldQuestionDto[]> {
    const processing = processingService(
      batch.fixture.api.pool,
      batch.fixture.config,
      lockCaptureForEdit,
    )
    const read = await processing.fieldQuestions(batch.batchId)
    return read.questions.filter((question) => question.lot_id === lotId)
  }

  /** The lot's asked fields as attention reads them, and the Examine step's question counts. */
  async function openCounts(batch: Batch, lotId: string) {
    // The read attention projects Needs you, Needs answer and the step counts from.
    const read = await recordsWithProcessing(
      batch.fixture.api.pool,
      batch.fixture.config,
      batch.batchId,
      { mediaEnabled: true },
    )
    // The header's Processing part; this pool has no grants for its import part.
    const header = await transaction(batch.fixture.api.pool, async (client) => {
      await prepareMediaTransaction(client)
      const activity = await processingActivity(client, batch.fixture.config)
      return processingHeaderWork(client, batch.fixture.config, activity, batch.batchId)
    })
    const steps = header.batchSteps.find((entry) => entry.batch_id === batch.batchId)!
    return {
      asked: read.fieldQuestions.filter((question) => question.lot_id === lotId).length,
      examine: read.stageWork!.steps.examine.questions,
      header: steps.steps.examine.questions,
    }
  }

  test('a field’s question opens, follows the settings, and ends with a newer record or the operator’s value', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    assert.deepEqual(await questionsOf(batch, led.lot.id), [])
    const before = await openCounts(batch, led.lot.id)
    assert.strictEqual(before.asked, 0)

    const low = await result(
      session.propose(lead, facts(led, { quantity: estimate(led, '50', 'low', ['100']) })),
    )
    assert.strictEqual(low.ok, true, JSON.stringify(low))
    const [asked] = await questionsOf(batch, led.lot.id)
    assert.strictEqual(asked.field, 'quantity')
    assert.strictEqual(asked.prompt, 'How many LEDs are on the reel?')
    assert.strictEqual(asked.step.assumption, 'Uses 50 until answered')
    assert.deepEqual(
      asked.step.answer.kind === 'choice'
        ? asked.step.answer.options.map((option) => option.label)
        : [],
      ['Keep 50', '100'],
    )
    // Attention's read carries it, and both Examine step counts count it.
    assert.deepEqual(await openCounts(batch, led.lot.id), {
      asked: 1,
      examine: before.examine + 1,
      header: before.header + 1,
    })

    // Saving Low values as holding changes the assumption, and so the basis, at once.
    const saved = await readAgentSettings(fixture.api.pool, fixture.config)
    await saveAgentSettings(fixture.api.pool, fixture.config, {
      ...singleProvider({
        expected_revision: saved.revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
      }),
      low_confidence: 'holding',
    })
    const [held] = await questionsOf(batch, led.lot.id)
    assert.strictEqual(held.step.assumption, 'Held until answered')
    assert.notStrictEqual(held.basis, asked.basis)

    const counted = await result(
      session.propose(lead, facts(led, { quantity: estimate(led, '100', 'high') })),
    )
    assert.strictEqual(counted.ok, true, JSON.stringify(counted))
    assert.deepEqual(await questionsOf(batch, led.lot.id), [])

    const again = await result(
      session.propose(lead, facts(led, { quantity: estimate(led, '60', 'low') })),
    )
    assert.strictEqual(again.ok, true, JSON.stringify(again))
    const [reopened] = await questionsOf(batch, led.lot.id)
    assert.deepEqual(reopened.step.answer, { kind: 'number' })
    assert.notStrictEqual(reopened.basis, held.basis)

    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.lot.id,
      quantity: { mode: 'set', value: '58' },
    })
    assert.deepEqual(await questionsOf(batch, led.lot.id), [])
    assert.deepEqual(await openCounts(batch, led.lot.id), before)
  })

  test('question material takes no room from the batch’s results, and is served by its own read', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const doubtful = (value: unknown, text: string) => ({
      value,
      confidence: 'low',
      sources: [led.reading],
      question: { prompt: `Is it ${text}?`, free_text: true },
    })
    // Sixty-four fields with material: far more than their largest questions would leave room for.
    for (let n = 0; n < 16; n += 1) {
      const published = await result(
        session.propose(lead, {
          proposal: {
            ...facts(led, { quantity: estimate(led, `${n + 1}`, 'low') }).proposal,
            packaging: doubtful({ kind: 'reel', seal: 'sealed' }, 'a sealed reel'),
            date_code: doubtful('2318', '2318'),
            condition: doubtful('new', 'new'),
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }

    const served = await fixture.http(`/batches/${batch.batchId}/field-questions`)
    assert.strictEqual(served.status, 200, JSON.stringify(served.value))
    validate('FieldQuestions', served.value)
    const read = served.value as FieldQuestionsDto
    assert.strictEqual(read.capture_revision, (await snapshotOf(fixture, batch.batchId)).revision)
    // Only the newest record asks.
    assert.deepEqual(read.questions.map((question) => question.field).sort(), [
      'condition',
      'date_code',
      'packaging',
      'quantity',
    ])
    const snapshot = await fixture.http(`/batches/${batch.batchId}/processing`)
    assert.strictEqual(snapshot.status, 200)
    assert.notProperty(snapshot.value, 'field_questions')
  })

  test('an answer shown with the current basis is the operator’s value; an old one is refused with the questions as they are', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const publish = async (value: string) => {
      const published = await result(
        session.propose(lead, facts(led, { quantity: estimate(led, value, 'low', ['100']) })),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }
    const send = async (basis: string, answer: object) =>
      fixture.http(`/batches/${batchId}/field-answers`, {
        lot_id: led.lot.id,
        field: 'quantity',
        basis,
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        answer,
      })

    await publish('50')
    const [shown] = await questionsOf(batch, led.lot.id)
    // A newer record changes the question, so the answer to the one shown is refused.
    await publish('60')
    const [current] = await questionsOf(batch, led.lot.id)
    const stale = await send(shown.basis, { kind: 'choice', option_id: '1' })
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.deepEqual(stale.value, {
      ...(stale.value as object),
      code: 'field_question_changed',
      questions: [current],
    })

    // Text is no quantity: refused, and nothing is set.
    const words = await send(current.basis, { kind: 'text', text: 'about a hundred' })
    assert.strictEqual(words.status, 422, JSON.stringify(words.value))
    assert.strictEqual((words.value as { code: string }).code, 'invalid_field_answer')

    const answered = await send(current.basis, { kind: 'choice', option_id: '1' })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const lot = (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === led.lot.id)!
    assert.deepEqual(lot.quantity, { mode: 'set', value: '100' })
    assert.deepEqual(await questionsOf(batch, led.lot.id), [])
  })

  test('a lot asks nothing once a round is approved for it, and refuses an answer still on a page', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const before = await openCounts(batch, led.lot.id)
    const lead = await running(fixture, batch.leadAttempt)
    const published = await result(
      tools(batch).propose(lead, facts(led, { quantity: estimate(led, '50', 'low', ['100']) })),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const [shown] = await questionsOf(batch, led.lot.id)
    assert.strictEqual(shown.field, 'quantity')
    // Records reads which round has the lot, as every deployment's API role may.
    await grantManual(fixture.db.pool, fixture.api.name, 'api')
    const recordAsks = async () => {
      const { api, config } = fixture
      const { records } = await recordsReader(api.pool, config, config, true)(batchId)
      return records.find((record) => record.key === `stock_item:${led.lot.id}`)!.asked
    }
    assert.deepEqual(await recordAsks(), [{ field: 'quantity', line: 'question' }])

    const { actorId, targetId, targetContextId } = fixture.config
    await approveContribution(fixture.db.pool, targetId, led.lot.id, {
      actorId,
      contextId: targetContextId,
    })

    assert.deepEqual(await questionsOf(batch, led.lot.id), [])
    assert.isUndefined(await recordAsks())
    assert.deepEqual(await openCounts(batch, led.lot.id), before)
    const { revision } = await snapshotOf(fixture, batchId)
    const late = await fixture.http(`/batches/${batchId}/field-answers`, {
      lot_id: led.lot.id,
      field: 'quantity',
      basis: shown.basis,
      expected_capture_revision: revision,
      answer: { kind: 'choice', option_id: '1' },
    })
    assert.strictEqual(late.status, 409, JSON.stringify(late.value))
    assert.deepInclude(late.value as object, { code: 'field_question_changed', questions: [] })
    assert.strictEqual((await snapshotOf(fixture, batchId)).revision, revision)
  })

  test('an identity edit sent from its question applies only while the question is asked with that basis', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const doubtful = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          summary: 'Red LEDs.',
          sources: [led.note],
          relies_on: { fields: ['identity'], sources: led.sources },
          markings: [
            { observation_id: led.lot.evidence_observation_ids[0], text: ['LED 0603 red'] },
          ],
          candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'low', sources: [led.reading] }],
          questions: { mpn: { prompt: 'Which part number is on the reel?', free_text: true } },
        },
      }),
    )
    assert.strictEqual(doubtful.ok, true, JSON.stringify(doubtful))
    const asked = (await questionsOf(batch, led.lot.id)).filter(
      (question) => question.field === 'mpn',
    )
    assert.strictEqual(asked.length, 1)
    const refs = await catalogue(batch)
    const start = async (basis: string) =>
      fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: (await snapshotOf(fixture, batchId)).revision,
        field_basis: { lot_id: led.lot.id, basis, manufacturer_name: null },
        change: {
          kind: 'start_part',
          label: 'Red LED',
          lot_ids: [led.lot.id],
          spec: {
            name: 'Red LED',
            category: refs.category,
            parameters: [],
            manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
            supplier: null,
            tags: [],
          },
        },
      })

    const before = await snapshotOf(fixture, batchId)
    const stale = await start('f'.repeat(64))
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual((stale.value as { code: string }).code, 'field_question_changed')
    assert.deepEqual(
      (stale.value as { questions: FieldQuestionDto[] }).questions.filter(
        (question) => question.field === 'mpn',
      ),
      asked,
    )
    assert.deepEqual(await snapshotOf(fixture, batchId), before)

    const started = await start(asked[0].basis)
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    const lot = (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === led.lot.id)!
    assert.isString(lot.part_subject_id)
    // The identity is now the operator's, so the question has ended.
    assert.deepEqual(
      (await questionsOf(batch, led.lot.id)).filter((question) => question.field === 'mpn'),
      [],
    )
  })

  test('packaging, condition and date-code answers are the operator’s stock details, each ending its question', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const low = (value: unknown, alternatives: unknown[], prompt: string, freeText = true) => ({
      value,
      confidence: 'low',
      sources: [led.reading],
      ...(alternatives.length
        ? {
            alternatives: alternatives.map((other) => ({
              value: other,
              confidence: 'low',
              sources: [led.reading],
            })),
          }
        : {}),
      question: { prompt, free_text: freeText },
    })
    const published = await result(
      tools(batch).propose(lead, {
        proposal: {
          ...facts(led, { quantity: estimate(led, '500', 'high') }).proposal,
          packaging: low(
            { kind: 'Cut tape', seal: 'opened' },
            [{ kind: 'Reel', seal: 'sealed' }],
            'How is it packed?',
            false,
          ),
          condition: low('used', ['new'], 'What condition are these in?'),
          date_code: { ...low('2318', [], 'Which date code is printed?') },
        },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const asked = async (field: string) =>
      (await questionsOf(batch, led.lot.id)).find((question) => question.field === field)
    const answer = async (field: string, body: object) => {
      const question = await asked(field)
      assert.ok(question, `${field} is not asked`)
      return fixture.http(`/batches/${batchId}/field-answers`, {
        lot_id: led.lot.id,
        field,
        basis: question.basis,
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        answer: body,
      })
    }
    const REEL = { mode: 'set', value: { kind: 'Reel', seal: 'sealed' } } as const
    const stock = async () =>
      lotStockSelections((await snapshotOf(fixture, batchId)).stock, led.lot.id)

    // The reel, as its alternative by index: the structured value, not its words.
    const packed = await answer('packaging', { kind: 'choice', option_id: '1' })
    assert.strictEqual(packed.status, 200, JSON.stringify(packed.value))
    assert.deepEqual((await stock()).packaging, REEL)
    assert.isUndefined(await asked('packaging'))

    const dated = await answer('date_code', { kind: 'text', text: '2319' })
    assert.strictEqual(dated.status, 200, JSON.stringify(dated.value))
    // A date code is the lot's batch code.
    assert.deepEqual((await stock()).batch, { mode: 'set', value: '2319' })
    assert.isUndefined(await asked('date_code'))

    const condition = await asked('condition')
    assert.ok(condition)
    const options = condition.step.answer.kind === 'choice' ? condition.step.answer.options : []
    const fresh = options.find((option) => /new/i.test(option.label))
    const conditioned = await answer(
      'condition',
      fresh ? { kind: 'choice', option_id: fresh.id } : { kind: 'text', text: 'new' },
    )
    assert.strictEqual(conditioned.status, 200, JSON.stringify(conditioned.value))
    assert.isUndefined(await asked('condition'))
    // Each answer set only its own field: the others keep what was answered for them.
    const after = await stock()
    assert.deepEqual(after.packaging, REEL)
    assert.deepEqual(after.batch, { mode: 'set', value: '2319' })
    assert.strictEqual(after.condition.mode, 'set')
  })

  /**
   * A Low LED identity whose MPN and manufacturer are both asked. `before` runs first with the
   * edit helper, since a change to the lot's Part waits for Examine's next identity.
   */
  async function doubtfulIdentity(
    t: TestContext,
    before?: (
      batch: Batch,
      edit: (change: object) => Promise<{ status: number; value: unknown }>,
    ) => Promise<void>,
  ) {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const plainEdit = async (change: object) =>
      fixture.http(`/batches/${batch.batchId}/edits`, {
        expected_revision: (await snapshotOf(fixture, batch.batchId)).revision,
        change,
      })
    await before?.(batch, plainEdit)
    const led = await ledLot(batch)
    /** Publishes a Low MPN and manufacturer, both asked, with `given` in place of its fields. */
    const publish = async (given: object) => {
      const published = await result(
        tools(batch).propose(lead, {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: led.lot.id,
            summary: 'Red LEDs.',
            sources: [led.note],
            relies_on: { fields: ['identity'], sources: led.sources },
            markings: [
              { observation_id: led.lot.evidence_observation_ids[0], text: ['LED 0603 red'] },
            ],
            candidates: [
              {
                mpn: 'LTST-C191KRKT',
                manufacturer: 'Lite-On',
                confidence: 'low',
                sources: [led.reading],
              },
            ],
            questions: {
              mpn: { prompt: 'Which part number is on the reel?', free_text: true },
              manufacturer: { prompt: 'Who made it?', free_text: true },
            },
            ...given,
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }
    await publish({})
    const edit = async (change: object, basis?: string, name: string | null = null) =>
      fixture.http(`/batches/${batch.batchId}/edits`, {
        expected_revision: (await snapshotOf(fixture, batch.batchId)).revision,
        ...(basis ? { field_basis: { lot_id: led.lot.id, basis, manufacturer_name: name } } : {}),
        change,
      })
    const identityAsked = async () =>
      (await questionsOf(batch, led.lot.id)).filter(
        (question) => question.field === 'mpn' || question.field === 'manufacturer',
      )
    return { batch, led, refs: await catalogue(batch), edit, identityAsked, publish }
  }

  test('a lot linked to a Part with no spec takes its identity as a part create, only with the current basis', async (t) => {
    let partId = ''
    const { batch, refs, edit, identityAsked } = await doubtfulIdentity(t, async (formed, send) => {
      assert.strictEqual((await send({ kind: 'add_part', label: 'Red LED' })).status, 200)
      const snapshot = await snapshotOf(formed.fixture, formed.batchId)
      partId = snapshot.parts.at(-1)!.id
      const lot = await formed.lot('led 0603 red')
      const linked = await send({ kind: 'lot', id: lot.id, part_subject_id: partId })
      assert.strictEqual(linked.status, 200, JSON.stringify(linked.value))
    })
    const { fixture, batchId } = batch
    const asked = await identityAsked()
    assert.deepEqual(asked.map((question) => question.field).sort(), ['manufacturer', 'mpn'])
    // Both fields' questions share the identity basis, since the edit writes both.
    assert.strictEqual(asked[0].basis, asked[1].basis)
    const create = {
      kind: 'part',
      id: partId,
      choice: {
        mode: 'create',
        spec: {
          name: 'Red LED',
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
          supplier: null,
          tags: [],
        },
      },
    }
    const before = await snapshotOf(fixture, batchId)
    const stale = await edit(create, 'f'.repeat(64))
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual((stale.value as { code: string }).code, 'field_question_changed')
    assert.deepEqual(await snapshotOf(fixture, batchId), before)

    // A session reads a company named the same but for its case, which only the operator can settle.
    const known = before.observations.find((item) => item.id === refs.company.observation_id)!
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       SELECT $1,batch_id,target_id,target_context_id,model,'9062',upper(label),observed_at+interval '1 second',mapping
       FROM capture_observation WHERE id=$2`,
      [randomUUID(), known.id],
    )
    const several = await edit(create, asked[0].basis, known.label)
    assert.strictEqual(several.status, 409, JSON.stringify(several.value))
    assert.deepInclude(several.value as object, {
      code: 'company_ambiguous',
      companies: [
        { pk: known.pk, name: known.label },
        { pk: '9062', name: known.label.toUpperCase() },
      ],
    })

    const created = await edit(create, asked[0].basis)
    assert.strictEqual(created.status, 200, JSON.stringify(created.value))
    const part = (await snapshotOf(fixture, batchId)).parts.find((item) => item.id === partId)!
    const manufacturer: unknown = part.choice.mode === 'create' && part.choice.spec.manufacturer
    assert.deepEqual(manufacturer, { company: refs.company, mpn: 'LTST-C191KRKT' })
    // The identity is now the operator's, so neither field is asked.
    assert.deepEqual(await identityAsked(), [])
  })

  test('a started Part with no MPN takes its identity as set_mpn, only with the current basis', async (t) => {
    const { batch, led, refs, edit, identityAsked } = await doubtfulIdentity(t)
    const { fixture, batchId } = batch
    const started = await edit({
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [led.lot.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: null,
        supplier: null,
        tags: [],
      },
    })
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    const partId = (await snapshotOf(fixture, batchId)).lots.find(
      (lot) => lot.id === led.lot.id,
    )!.part_subject_id!
    const asked = await identityAsked()
    assert.isAbove(asked.length, 0, 'a Part with no MPN still asks for the identity')
    const setMpn = {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: { op: 'set_mpn', company: refs.company, mpn: 'LTST-C191KRKT', base: null },
    }
    const before = await snapshotOf(fixture, batchId)
    const stale = await edit(setMpn, 'f'.repeat(64))
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual((stale.value as { code: string }).code, 'field_question_changed')
    assert.deepEqual(await snapshotOf(fixture, batchId), before)

    const set = await edit(setMpn, asked[0].basis)
    assert.strictEqual(set.status, 200, JSON.stringify(set.value))
    assert.deepEqual(await identityAsked(), [])
  })

  test('an MPN asked beside an accepted manufacturer is answered with the basis shown, refused once the manufacturer changes', async (t) => {
    const madeBy = (manufacturer: string, source: unknown) => ({
      candidates: [{ manufacturer, confidence: 'high', sources: [source] }],
      undetermined: { mpn: { why: 'The label is torn.' } },
      questions: { mpn: { prompt: 'Which part number is on the reel?', free_text: true } },
    })
    const { batch, led, refs, edit, identityAsked, publish } = await doubtfulIdentity(t)
    const source = led.reading
    await publish(madeBy('Lite-On', source))
    const start = {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [led.lot.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
        supplier: null,
        tags: [],
      },
    }
    const [shown, ...others] = await identityAsked()
    assert.strictEqual(shown.field, 'mpn')
    assert.deepEqual(others, [])

    // Only the manufacturer changed, which was never asked: the answer writes both, so it is stale.
    await publish(madeBy('Kingbright', source))
    const before = await snapshotOf(batch.fixture, batch.batchId)
    const stale = await edit(start, shown.basis)
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual((stale.value as { code: string }).code, 'field_question_changed')
    assert.deepEqual(await snapshotOf(batch.fixture, batch.batchId), before)

    const [current] = await identityAsked()
    const applied = await edit(start, current.basis)
    assert.strictEqual(applied.status, 200, JSON.stringify(applied.value))
    assert.deepEqual(await identityAsked(), [])
  })

  test('confirming an identity Match already searched does not search again', async (t) => {
    const { batch, led, refs, edit, identityAsked } = await doubtfulIdentity(t)
    await settleClear(batch.fixture)
    const lotMatch = async () => {
      const read = await batch.fixture.http(`/batches/${batch.batchId}/match`)
      return (read.value as BatchMatchDto).lots.find((lot) => lot.lot_id === led.lot.id)!
    }
    const searched = await lotMatch()
    const [question] = await identityAsked()
    const confirmed = await edit(
      {
        kind: 'start_part',
        label: 'Red LED',
        lot_ids: [led.lot.id],
        spec: {
          name: 'Red LED',
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
          supplier: null,
          tags: [],
        },
      },
      question.basis,
    )
    assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
    const after = await lotMatch()
    assert.strictEqual(after.generation, searched.generation)
    assert.strictEqual(after.state, searched.state)
  })

  test('an ask about an asked field needs new evidence or a conflict, and one the operator gave needs a conflict', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const identityAsk = (extra: object = {}) =>
      result(
        session.ask(lead, {
          ...syntheticQuestion(led.lot.id),
          fields: ['identity'],
          title: 'Which LED is it',
          steps: [
            {
              id: 'mpn',
              prompt: 'Which part number is printed on the reel?',
              assumption: 'Using LTST-C191KRKT until answered.',
              answer: { kind: 'text' },
            },
          ],
          ...extra,
        }),
      )
    const issues = (refused: { issues?: { path: string; rule: string }[] }) =>
      (refused.issues ?? []).map((issue) => `${issue.rule} ${issue.path}`)
    const version = (await snapshotOf(fixture, batchId)).evidence_observations[0]
    const evidence = await fixture.db.pool.query<{ evidence_id: string }>(
      'SELECT evidence_id FROM media_version WHERE id=$1',
      [version.evidence_version_id],
    )
    const newEvidence = [
      { evidence_id: evidence.rows[0].evidence_id, version_id: version.evidence_version_id },
    ]

    const doubtful = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          summary: 'Red LEDs.',
          sources: [led.note],
          relies_on: { fields: ['identity'], sources: led.sources },
          markings: [
            { observation_id: led.lot.evidence_observation_ids[0], text: ['LED 0603 red'] },
          ],
          candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'low', sources: [led.reading] }],
          questions: { mpn: { prompt: 'Which part number is on the reel?', free_text: true } },
        },
      }),
    )
    assert.strictEqual(doubtful.ok, true, JSON.stringify(doubtful))
    // The MPN is asked: an ask about the identity with nothing new is asked twice.
    const repeated = await identityAsk()
    assert.strictEqual(repeated.error, 'validation_failed', JSON.stringify(repeated))
    assert.deepEqual(issues(repeated), ['asked_twice /fields'])

    // Once the operator gives the identity, new evidence alone no longer asks again.
    const refs = await catalogue(batch)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [led.lot.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
        supplier: null,
        tags: [],
      },
    })
    const after = await identityAsk({ new_evidence: newEvidence })
    assert.strictEqual(after.error, 'validation_failed', JSON.stringify(after))
    assert.deepEqual(issues(after), ['asked_twice /fields'])
    const conflicting = await identityAsk({ conflict: 'The reel label reads LTST-C191TBKT.' })
    assert.strictEqual(conflicting.ok, true, JSON.stringify(conflicting))
    assert.strictEqual(conflicting.existing_question, undefined)
  })

  test('an asked field with evidence its question does not show is asked again', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const version = (await snapshotOf(fixture, batchId)).evidence_observations[0]
    const evidence = await fixture.db.pool.query<{ evidence_id: string }>(
      'SELECT evidence_id FROM media_version WHERE id=$1',
      [version.evidence_version_id],
    )
    const doubtful = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          summary: 'Red LEDs.',
          sources: [led.note],
          relies_on: { fields: ['identity'], sources: led.sources },
          markings: [
            { observation_id: led.lot.evidence_observation_ids[0], text: ['LED 0603 red'] },
          ],
          candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'low', sources: [led.reading] }],
          questions: { mpn: { prompt: 'Which part number is on the reel?', free_text: true } },
        },
      }),
    )
    assert.strictEqual(doubtful.ok, true, JSON.stringify(doubtful))
    const asked = await result(
      session.ask(lead, {
        ...syntheticQuestion(led.lot.id),
        fields: ['identity'],
        steps: [
          {
            id: 'mpn',
            prompt: 'Which part number is printed on the reel?',
            assumption: 'Using LTST-C191KRKT until answered.',
            answer: { kind: 'text' },
          },
        ],
        new_evidence: [
          { evidence_id: evidence.rows[0].evidence_id, version_id: version.evidence_version_id },
        ],
      }),
    )
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    assert.strictEqual(asked.existing_question, undefined)
  })

  test('figures on NOS signals are checked as the other facts’ are, and shown to nobody', async (t) => {
    const { batch, session, lead, reel } = await fieldFigureBatch(t)
    const { fixture } = batch
    const led = await ledLot(batch)
    const signals = (level: 'low' | 'undetermined', figures: object[]) => {
      const question = { prompt: 'Is the label an old one?', free_text: true, figures }
      const nos_signals =
        level === 'low'
          ? { value: ['Faded label'], confidence: 'low', sources: [led.reading], question }
          : { determined: false, why: 'The label is torn.', question }
      return {
        proposal: {
          ...facts(led, { quantity: estimate(led, '50', 'high') }).proposal,
          nos_signals,
        },
      }
    }
    const store = await temporaryStore(t, fixture.db.pool)
    const unread = await seedPages(fixture, store, batch.batchId, {
      label: 'Never fetched',
      mediaType: 'image/png',
      pages: [await patternedPage(384, 256)],
    })
    const undelivered = {
      ...reel,
      source: { ...reel.source, evidence_id: unread.evidence, version_id: unread.version },
    }
    for (const level of ['low', 'undetermined'] as const) {
      const unseen = await result(session.propose(lead, signals(level, [reel, undelivered])))
      assert.strictEqual(unseen.error, 'source_not_delivered', JSON.stringify(unseen))
      assert.deepEqual(
        (unseen.issues as { path: string }[]).map((issue) => issue.path),
        ['/proposal/nos_signals/question/figures/1/source/version_id'],
      )
      const noPage = await result(
        session.propose(lead, signals(level, [{ ...reel, source: { ...reel.source, page: 2 } }])),
      )
      assert.strictEqual(noPage.error, 'validation_failed', JSON.stringify(noPage))

      const published = await result(session.propose(lead, signals(level, [reel])))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      const kept = await fixture.db.pool.query(
        `SELECT 1 FROM processing_proposal_figure WHERE proposal_id=$1
         UNION ALL SELECT 1 FROM processing_figure_render`,
        [published.id],
      )
      assert.strictEqual(kept.rowCount, 0, 'no figure row and no view to render')
      assert.deepEqual(await questionsOf(batch, led.lot.id), [])
    }
  })

  test('a field question’s figures are stored with its record, charged, and shown with their render state', async (t) => {
    const { batch, session, lead, reel, withFigure } = await fieldFigureBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)

    // A figure checked as an ask's is, its refusal naming where it sits in the record.
    const noPage = await result(
      session.propose(lead, withFigure([{ ...reel, source: { ...reel.source, page: 2 } }])),
    )
    assert.strictEqual(noPage.error, 'validation_failed', JSON.stringify(noPage))
    assert.strictEqual(
      (noPage.issues as { path: string }[])[0].path,
      '/proposal/quantity/question/figures/0/source/page',
    )

    const before = await transaction(fixture.api.pool, (client) =>
      batchResultBytes(client, batchId),
    )
    const published = await result(session.propose(lead, withFigure([reel])))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const stored = await fixture.db.pool.query<{ field: string; figure_index: number }>(
      'SELECT field, figure_index FROM processing_proposal_figure WHERE proposal_id=$1',
      [published.id],
    )
    assert.deepEqual(stored.rows, [{ field: 'quantity', figure_index: 1 }])
    const after = await transaction(fixture.api.pool, (client) => batchResultBytes(client, batchId))
    const recordBytes = await fixture.db.pool.query<{ bytes: number }>(
      'SELECT octet_length(value_bytes) AS bytes FROM processing_proposal WHERE id=$1',
      [published.id],
    )
    assert.strictEqual(
      BigInt(after.rows[0].bytes) - BigInt(before.rows[0].bytes),
      BigInt(recordBytes.rows[0].bytes + RESULT_PROJECTION_BYTES),
    )

    // An ask whose only evidence is the photo the question already shows repeats it.
    const repeat = await result(
      session.ask(lead, {
        ...syntheticQuestion(led.lot.id),
        new_evidence: [
          { evidence_id: reel.source.evidence_id, version_id: reel.source.version_id },
        ],
      }),
    )
    assert.deepEqual(
      (repeat.issues as { rule: string }[] | undefined)?.map((issue) => issue.rule),
      ['asked_twice'],
      JSON.stringify(repeat),
    )

    const [question] = await questionsOf(batch, led.lot.id)
    assert.strictEqual(question.figures?.length, 1)
    assert.deepEqual(
      question.figures![0].sizes.map(({ size }) => size),
      ['thumb', 'view'],
    )
    assert.deepEqual(
      { ...question.figures![0], page_width: 0, page_height: 0 },
      {
        ...reel,
        proposal_id: String(published.id),
        index: 1,
        state: 'preparing',
        document: false,
        evidence_label: question.figures![0].evidence_label,
        page_width: 0,
        page_height: 0,
        sizes: question.figures![0].sizes,
      },
    )

    // A removed photo's view waits to render again.
    const store = await temporaryStore(t, fixture.db.pool)
    await fixture.stop()
    await fixture.start({ mediaStore: store })
    await fixture.db.pool.query(
      `UPDATE processing_figure_render r SET state='failed', attempts=3, settled_at=now()
         FROM processing_proposal_figure f
        WHERE f.proposal_id=$1 AND r.purpose='view' AND r.recipe_digest=f.recipe_digest`,
      [published.id],
    )
    await mediaEditor(fixture.api.pool, fixture.config, batchId).applied({
      kind: 'remove',
      evidence_ids: [reel.source.evidence_id],
    })
    const media = await mediaRole(fixture)
    const swept = await sweepFigureRenders(media.pool, store, fixture.config).finally(() =>
      media.close(),
    )
    assert.strictEqual(swept.requeued, 1)
    // Its record relied on the photo, so it is stale and nothing shows the figure.
    assert.deepEqual(
      (await questionsOf(batch, led.lot.id)).flatMap((item) => item.figures ?? []),
      [],
    )
  })

  test('a part number Research wasn’t sure of stays out of the plan once its lot is started fresh', async (t) => {
    const batch = await formedBatch(t, {
      note: 'LED 0603 red ×500',
      profileId: 'shared-vm-agent/4',
    })
    const { fixture, batchId } = batch
    const { pool } = fixture.db
    const [{ id: lotId }] = (await snapshotOf(fixture, batchId)).lots.filter(
      (lot) => lot.origin === 'agent',
    )
    const { category } = await catalogue(batch)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [lotId],
      spec: {
        name: 'Red LED',
        category,
        parameters: [],
        manufacturer: null,
        supplier: null,
        tags: [],
      },
    })
    await settleClear(fixture)
    const { job_id: jobId } = (await batch.successors(lotId)).find(
      (row) => row.stage === 'research',
    )!
    const attempt = async () =>
      (
        await pool.query<{ id: string }>(
          'SELECT current_attempt_id AS id FROM processing_job WHERE id=$1',
          [jobId],
        )
      ).rows[0].id
    /** The lot's part number and maker as its plan uses them, and what its Part takes. */
    const planned = async () => {
      const capture = await snapshotOf(fixture, batchId)
      const state = await transaction(fixture.api.pool, (client) =>
        batchAgentState(client, fixture.config, capture, { lock: false, fillConfirmations: [] }),
      )
      const { outcomes, parts } = lotAgentOutcomes(state, capture, [lotId])
      return {
        used: outcomes
          .get(lotId)!
          .filter(({ field }) => field.field === 'mpn' || field.field === 'manufacturer')
          .map(({ field, outcome }) => [field.text, outcome.used]),
        filled: [...parts.values()].map((part) => part.filled?.spec.manufacturer),
      }
    }

    const { manifest } = await lotInputOf(fixture, await attempt())
    const { note, reliesOn } = citations(manifest)
    const evidence = { confidence: 'low', sources: [note] }
    const amended = await result(
      tools(batch).propose(await running(fixture, await attempt()), {
        proposal: {
          schema_version: 'research-identity/1',
          subject_id: lotId,
          summary: 'A likely part number.',
          sources: [note],
          relies_on: reliesOn,
          resolution: 'resolved',
          mpn: 'LTST-C190KRKT',
          mpn_evidence: evidence,
          manufacturer: 'Lite-On',
          manufacturer_evidence: evidence,
        },
      }),
    )
    assert.strictEqual(amended.ok, true, JSON.stringify(amended))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleClear(fixture)
    const unconfirmed = {
      used: [
        ['LTST-C190KRKT', 'provisional'],
        ['Lite-On', 'provisional'],
      ],
      filled: [undefined],
    }
    assert.deepEqual(await planned(), unconfirmed)

    const failed = await attempt()
    await running(fixture, failed)
    await transaction(fixture.runner.pool, (client) =>
      setSessionState(client, failed, jobId, 'failed'),
    )
    assert.strictEqual(await replace(fixture, batchId, jobId, failed), 'accepted')
    assert.deepEqual(await planned(), unconfirmed)
  })
})
