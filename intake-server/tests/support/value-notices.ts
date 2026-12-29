/** A formed batch's lead publishing values, and the overrides its sessions were told. */
import assert from 'node:assert/strict'
import type { RevisionChangeDto } from '@invimport/contracts'

import { result, revisions, tools } from './stage-outputs.ts'
import { running } from './stage-sessions.ts'
import type { Led } from './lead-facts.ts'
import type { Batch } from './lot-pipeline.ts'

/** The part of a batch the reads below need, so a test that forms its own can use them. */
type Held = Pick<Batch, 'fixture'>

export type Override = Extract<RevisionChangeDto, { kind: 'override' }>

/** Every override item on a lineage, in order, whole or in parts. */
export async function overrideItems(batch: Held, lineageId: string) {
  const rows = await batch.fixture.db.pool.query<{ key: string }>(
    `SELECT idempotency_key AS key FROM agent_session_inbox
     WHERE session_lineage_id=$1 AND idempotency_key LIKE 'override:%' ORDER BY seq`,
    [lineageId],
  )
  const items = (await revisions(batch.fixture, lineageId))
    .map((item) => ({
      item,
      overrides: (item.changes ?? []).filter(
        (change): change is Override => change.kind === 'override',
      ),
    }))
    .filter(({ overrides }) => overrides.length)
  assert.equal(rows.rows.length, items.length, 'an override item is keyed otherwise')
  return items.map((item, index) => ({ ...item, key: rows.rows[index].key }))
}

/** What a lineage was told, as `field: agent -> operator (via)`. */
export async function toldValues(batch: Held, lineageId: string) {
  return (await overrideItems(batch, lineageId)).map(({ overrides }) =>
    overrides
      .map(
        (change) =>
          `${change.field}: ${change.agent_value} -> ${change.operator_value} (${change.via})`,
      )
      .sort(),
  )
}

/** The lead publishes a lot's facts, each value High and read off its reel, and `more` as given. */
export async function publishFacts(
  batch: Batch,
  led: Led,
  values: Record<string, unknown>,
  more: object = {},
) {
  const from = (value: unknown) => ({ value, confidence: 'high', sources: [led.reading] })
  const { quantity, ...stock } = values
  const lead = await running(batch.fixture, batch.leadAttempt)
  const session = tools(batch)
  await result(session.read_batch(lead, {}))
  const published = await result(
    session.propose(lead, {
      proposal: {
        schema_version: 'examine-facts/1',
        subject_id: led.lot.id,
        summary: 'Red LEDs on a reel.',
        sources: [led.note],
        relies_on: { fields: ['quantity'], sources: led.sources },
        ...(quantity === undefined
          ? {}
          : { quantity: { ...from(quantity), basis: 'Printed on the reel.' } }),
        ...Object.fromEntries(Object.entries(stock).map(([field, value]) => [field, from(value)])),
        ...more,
      },
    }),
  )
  assert.equal(published.ok, true, JSON.stringify(published))
  return String(published.id)
}

/** The lead names the LED lot's MPN and maker. */
export async function publishIdentity(
  batch: Batch,
  led: Led,
  candidate: { mpn?: string; manufacturer?: string },
  more: object = {},
) {
  const lead = await running(batch.fixture, batch.leadAttempt)
  const published = await result(
    tools(batch).propose(lead, {
      proposal: {
        schema_version: 'examine-identity/2',
        subject_id: led.lot.id,
        summary: 'Red LEDs.',
        sources: [led.note],
        relies_on: { fields: ['identity'], sources: led.sources },
        markings: [
          { observation_id: led.lot.evidence_observation_ids![0], text: ['LED 0603 red'] },
        ],
        candidates: [{ ...candidate, confidence: 'high', sources: [led.reading] }],
        ...more,
      },
    }),
  )
  assert.equal(published.ok, true, JSON.stringify(published))
  return String(published.id)
}

/** Moves every value notice on a lineage back in time, as if the operator had edited then. */
export async function ageNotices(batch: Held, lineageId: string, seconds: number) {
  const client = await batch.fixture.db.pool.connect()
  try {
    // The inbox refuses updates by trigger; the replica role skips triggers for this transaction.
    await client.query('BEGIN')
    await client.query("SET LOCAL session_replication_role='replica'")
    await client.query(
      `UPDATE agent_session_inbox SET created_at=created_at - $2 * interval '1 second'
       WHERE session_lineage_id=$1 AND idempotency_key ~ '^(override|value):'`,
      [lineageId, seconds],
    )
    await client.query('COMMIT')
  } finally {
    client.release()
  }
}
