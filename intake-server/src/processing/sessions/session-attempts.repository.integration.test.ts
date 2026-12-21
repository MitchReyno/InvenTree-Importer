import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { FIELD_QUESTION_PROJECTION_BYTES } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { citations, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'
import { transaction } from '#/db/database.ts'
import { RESULT_PROJECTION_BYTES } from '#/processing/model.ts'
import { selectBatchResultBytes } from './session-attempts.repository.ts'

useSystemClock()

describe('the batch’s retained result bytes', () => {
  test('a record is charged its bytes and an allowance for each field it gives question material for', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
    const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
    const set = { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! }
    const relied = { ...reading, revision: observation.revision }
    const ask = (prompt: string) => ({ prompt, free_text: true })

    const retained = () =>
      transaction(fixture.api.pool, async (client) =>
        BigInt((await selectBatchResultBytes(client, batchId)).rows[0].bytes),
      )
    const recordBytes = (id: unknown) =>
      transaction(fixture.api.pool, async (client) =>
        BigInt(
          (
            await client.query<{ bytes: string }>(
              'SELECT octet_length(value_bytes)::text AS bytes FROM public.processing_proposal WHERE id=$1',
              [id],
            )
          ).rows[0].bytes,
        ),
      )
    const charged = async (proposal: object) => {
      const before = await retained()
      const published = await result(session.propose(lead, { proposal }))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return (await retained()) - before - (await recordBytes(published.id))
    }
    const allowance = (fields: number) =>
      BigInt(RESULT_PROJECTION_BYTES + fields * FIELD_QUESTION_PROJECTION_BYTES)

    // The quantity and condition ask; the date code has no material and is charged nothing more.
    const facts = await charged({
      schema_version: 'examine-facts/1',
      subject_id: lot.id,
      summary: 'Red LEDs on a reel.',
      sources: [note],
      relies_on: { fields: ['quantity'], sources: [note, set, relied] },
      quantity: {
        value: '50',
        basis: 'Estimated from the reel’s width.',
        confidence: 'low',
        sources: [reading],
        question: ask('How many LEDs are on the reel?'),
      },
      condition: { determined: false, why: 'The reel is wrapped.', question: ask('New or used?') },
      date_code: { value: '2318', confidence: 'high', sources: [reading] },
    })
    assert.strictEqual(facts, allowance(2))

    // Each identity field with material, determined or not.
    const identity = await charged({
      schema_version: 'examine-identity/2',
      subject_id: lot.id,
      summary: 'Red LEDs.',
      sources: [note],
      relies_on: { fields: ['identity'], sources: [note, set, relied] },
      markings: [{ observation_id: observation.id, text: ['LED 0603 red'] }],
      candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'low', sources: [reading] }],
      undetermined: { manufacturer: { why: 'No logo is visible.' } },
      questions: {
        mpn: ask('Which part number is on the reel?'),
        manufacturer: ask('Who made these LEDs?'),
      },
    })
    assert.strictEqual(identity, allowance(2))
  })
})
