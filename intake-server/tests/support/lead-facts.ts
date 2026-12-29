import { assert } from 'vitest'
import { type Batch } from './lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { readMatch } from '#/processing/match/state.service.ts'
import { currentLotFacts, stableIdentityOf } from '#/processing/stable-identity.service.ts'
import { citations } from './stage-outputs.ts'
import { snapshotOf } from './batch-routes.ts'
import { inputOf } from './stage-sessions.ts'

/** The LED lot the formed batch's lead counted at 500, with what its facts may rely on and cite. */
export async function ledLot(batch: Batch, label = 'led 0603 red') {
  const { fixture, batchId, leadAttempt } = batch
  const lot = await batch.lot(label)
  const snapshot = await snapshotOf(fixture, batchId)
  const observation = snapshot.evidence_observations!.find(
    (item) => item.id === lot.evidence_observation_ids![0],
  )!
  const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
  const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
  const relied = { ...reading, revision: observation.revision }
  const set = { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! }
  return { lot, observation, note, reading, relied, set, sources: [note, set, relied] }
}

export type Led = Awaited<ReturnType<typeof ledLot>>

export function facts(
  led: Led,
  values: { quantity: object } & Record<string, unknown>,
  sources: object[] = [],
) {
  return {
    proposal: {
      schema_version: 'examine-facts/1',
      subject_id: led.lot.id,
      summary: 'Red LEDs on a reel.',
      sources: [led.note],
      relies_on: { fields: ['quantity'], sources: [...led.sources, ...sources] },
      ...values,
    },
  }
}

export const counted = (led: Led, value = '500') => ({
  value,
  basis: 'Printed on the reel.',
  confidence: 'high',
  sources: [led.reading],
})

export async function currentness(batch: Batch, ids: string[]) {
  return transaction(batch.fixture.db.pool, (client) =>
    proposalCurrentnessFacts(client, batch.batchId, ids),
  )
}

export async function staleReason(batch: Batch, id: string) {
  return (await currentness(batch, [id])).get(id)?.stale ?? null
}

export async function matchGeneration(batch: Batch, lotId: string) {
  return transaction(batch.fixture.db.pool, async (client) => {
    const row = await readMatch(client, lotId)
    return String(row?.searchGeneration)
  })
}

export async function lotIdentity(batch: Batch, lotId: string) {
  const [id] = await transaction(batch.fixture.db.pool, (client) =>
    stableIdentityOf(client, batch.batchId, lotId),
  )
  assert.ok(id, 'the lot has a stable identity')
  return id
}

export async function lotFacts(batch: Batch, lotId: string) {
  return transaction(batch.fixture.db.pool, (client) =>
    currentLotFacts(client, batch.batchId, lotId),
  )
}
