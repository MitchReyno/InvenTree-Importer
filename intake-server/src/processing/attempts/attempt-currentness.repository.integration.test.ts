import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { transaction } from '#/db/database.ts'
import { selectOtherLotFacts } from './attempt-currentness.repository.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'

useSystemClock()

describe('attempt-currentness.repository', () => {
  test('a lot’s other facts are its current examine-facts/1 records, apart from the one named', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
    const snapshot = await snapshotOf(fixture, batchId)
    const lotNamed = (label: string) => snapshot.lots.find((lot) => lot.label === label)!
    const publish = async (lot: CaptureSnapshotDto['lots'][number], value: string) => {
      const observation = snapshot.evidence_observations!.find(
        (item) => item.id === lot.evidence_observation_ids![0],
      )!
      const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
      const published = await result(
        session.propose(lead, {
          proposal: {
            schema_version: 'examine-facts/1',
            subject_id: lot.id,
            summary: 'The lot as counted.',
            sources: [note],
            relies_on: {
              fields: ['quantity'],
              sources: [
                note,
                { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version },
                { ...reading, revision: observation.revision },
              ],
            },
            quantity: { value, basis: 'Counted.', confidence: 'high', sources: [reading] },
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return String(published.id)
    }
    const led = lotNamed('led 0603 red')
    const crystal = lotNamed('16 mhz crystal')
    const superseded = await publish(led, '500')
    const current = await publish(led, '480')
    const theirs = await publish(crystal, '3')
    const others = (lotId: string, except: string | null) =>
      transaction(fixture.db.pool, async (client) =>
        (await selectOtherLotFacts(client, batchId, lotId, except)).rows.map((row) => row.id),
      )

    // The superseded record is stale, and the lot's identity is no facts record.
    assert.deepEqual(await others(led.id, null), [current])
    assert.deepEqual(await others(led.id, current), [])
    assert.deepEqual(await others(crystal.id, null), [theirs])
    assert.notInclude(await others(led.id, null), superseded)
  })
})
