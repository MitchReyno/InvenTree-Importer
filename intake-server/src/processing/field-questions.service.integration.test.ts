import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import {
  FIELD_QUESTION_PROJECTION_BYTES,
  validate,
  type FieldQuestionDto,
} from '@invimport/contracts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { citations, edit, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { transaction } from '#/db/database.ts'
import { processingHeaderWork } from '#/header/processing.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { MAX_PROCESSING_SNAPSHOT_BYTES, SESSION_RESULT_BUDGET_BYTES } from './limits.ts'
import { processingActivity } from './read.service.ts'
import { batchResultBytes } from './reads.service.ts'
import { processingService } from './processing.service.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof formedBatch>>

describe('field questions', () => {
  /** The LED lot the formed batch's lead counted, with what its facts may rely on and cite. */
  async function ledLot(batch: Batch) {
    const lot = await batch.lot('led 0603 red')
    const snapshot = await snapshotOf(batch.fixture, batch.batchId)
    const observation = snapshot.evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    const { note } = citations((await inputOf(batch.fixture, batch.leadAttempt)).manifest)
    const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
    return {
      lot,
      note,
      reading,
      sources: [
        note,
        { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
        { ...reading, revision: observation.revision },
      ],
    }
  }

  type Led = Awaited<ReturnType<typeof ledLot>>

  function facts(led: Led, quantity: object) {
    return {
      proposal: {
        schema_version: 'examine-facts/1',
        subject_id: led.lot.id,
        summary: 'Red LEDs on a reel.',
        sources: [led.note],
        relies_on: { fields: ['quantity'], sources: led.sources },
        quantity,
      },
    }
  }

  const estimate = (led: Led, value: string, confidence: string, alternatives?: string[]) => ({
    value,
    basis: 'Estimated from the reel’s width.',
    confidence,
    sources: [led.reading],
    ...(alternatives
      ? {
          alternatives: alternatives.map((other) => ({
            value: other,
            confidence: 'medium',
            sources: [led.reading],
          })),
        }
      : {}),
    ...(confidence === 'low'
      ? { question: { prompt: 'How many LEDs are on the reel?', free_text: true } }
      : {}),
  })

  async function questionsOf(batch: Batch, lotId: string): Promise<FieldQuestionDto[]> {
    const processing = processingService(
      batch.fixture.api.pool,
      batch.fixture.config,
      lockCaptureForEdit,
    )
    const read = await processing.read(batch.batchId)
    return (read.field_questions ?? []).filter((question) => question.lot_id === lotId)
  }

  /** The lot's asked fields as attention reads them, and the Examine step's question counts. */
  async function openCounts(batch: Batch, lotId: string) {
    // The read attention projects Needs you, Needs answer and the step counts from.
    const read = await recordsReader(
      batch.fixture.api.pool,
      batch.fixture.config,
      batch.fixture.config,
      true,
    ).withProcessing(batch.batchId)
    // The header's Processing part; this pool has no grants for its import part.
    const header = await transaction(batch.fixture.api.pool, async (client) => {
      await prepareMediaTransaction(client)
      const activity = await processingActivity(client, batch.fixture.config)
      return processingHeaderWork(client, batch.fixture.config, activity, batch.batchId)
    })
    const steps = header.batchSteps.find((entry) => entry.batch_id === batch.batchId)!
    return {
      asked: (read.processing?.field_questions ?? []).filter(
        (question) => question.lot_id === lotId,
      ).length,
      examine: read.stageWork!.steps.examine.questions,
      header: steps.steps.examine.questions,
    }
  }

  test('a field’s question opens, follows the settings, and ends with a newer record or the operator’s value', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    assert.deepEqual(await questionsOf(batch, led.lot.id), [])
    const before = await openCounts(batch, led.lot.id)
    assert.strictEqual(before.asked, 0)

    const low = await result(session.propose(lead, facts(led, estimate(led, '50', 'low', ['100']))))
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

    const counted = await result(session.propose(lead, facts(led, estimate(led, '100', 'high'))))
    assert.strictEqual(counted.ok, true, JSON.stringify(counted))
    assert.deepEqual(await questionsOf(batch, led.lot.id), [])

    const again = await result(session.propose(lead, facts(led, estimate(led, '60', 'low'))))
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

  test('each field with question material is charged to the batch, so publishing stops before the snapshot overflows', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const retained = async () =>
      BigInt(
        (await transaction(fixture.api.pool, (client) => batchResultBytes(client, batch.batchId)))
          .rows[0].bytes,
      )
    const doubtful = (value: unknown, text: string) => ({
      value,
      confidence: 'low',
      sources: [led.reading],
      question: { prompt: `Is it ${text}?`, free_text: true },
    })
    const record = (n: number) => ({
      proposal: {
        ...facts(led, estimate(led, `${n + 1}`, 'low')).proposal,
        packaging: doubtful({ kind: 'reel', seal: 'sealed' }, 'a sealed reel'),
        date_code: doubtful('2318', '2318'),
        condition: doubtful('new', 'new'),
      },
    })

    const before = await retained()
    const first = await result(session.propose(lead, record(0)))
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    // Four fields with material: four allowances beyond the record's own bytes.
    assert.isAtLeast(Number((await retained()) - before), 4 * FIELD_QUESTION_PROJECTION_BYTES)

    let refused = -1
    for (let n = 1; n < 20; n += 1) {
      const next = await result(session.propose(lead, record(n)))
      if (!next.ok) {
        assert.strictEqual(next.error, 'capacity_reached')
        refused = n
        break
      }
    }
    // The records alone are small; their field questions fill the budget.
    assert.isAbove(refused, 0)
    assert.isBelow(
      refused,
      Math.ceil(SESSION_RESULT_BUDGET_BYTES / (4 * FIELD_QUESTION_PROJECTION_BYTES)),
    )
    const read = await processingService(fixture.api.pool, fixture.config, lockCaptureForEdit).read(
      batch.batchId,
    )
    validate('ProcessingSnapshot', read)
    assert.isAtMost(Buffer.byteLength(JSON.stringify(read)), MAX_PROCESSING_SNAPSHOT_BYTES)
  })

  test('an answer shown with the current basis is the operator’s value; an old one is refused with the questions as they are', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const publish = async (value: string) => {
      const published = await result(
        session.propose(lead, facts(led, estimate(led, value, 'low', ['100']))),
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

  /** A catalogue category and manufacturer, observed as Review's pickers record them. */
  async function catalogue(batch: Batch) {
    const { fixture, batchId } = batch
    const context = fixture.config.targetContextId
    const refs = { category: randomUUID(), company: randomUUID() }
    for (const [id, model, pk, label, mapping] of [
      [refs.category, 'category', '81', 'LEDs', { kind: 'category' }],
      [
        refs.company,
        'company',
        '61',
        'Lite-On',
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
    return {
      category: ref(refs.category, 'category', '81'),
      company: ref(refs.company, 'company', '61'),
    }
  }

  test('an identity edit sent from its question applies only while the question is asked with that basis', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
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
            { observation_id: led.lot.evidence_observation_ids![0], text: ['LED 0603 red'] },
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
        field_basis: { lot_id: led.lot.id, basis },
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

  test('an ask about an asked field needs new evidence or a conflict, and one the operator gave needs a conflict', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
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
    const version = (await snapshotOf(fixture, batchId)).evidence_observations![0]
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
            { observation_id: led.lot.evidence_observation_ids![0], text: ['LED 0603 red'] },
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
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const version = (await snapshotOf(fixture, batchId)).evidence_observations![0]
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
            { observation_id: led.lot.evidence_observation_ids![0], text: ['LED 0603 red'] },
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
})
