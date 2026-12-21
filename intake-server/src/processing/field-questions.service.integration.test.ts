import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { FieldQuestionDto } from '@invimport/contracts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { citations, edit, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { processingHeaderWork } from '#/header/processing.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { processingActivity } from './read.service.ts'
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
})
