import { getTableColumns } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { readEvidenceObservations } from './evidence-observation-read.service.ts'
import { captureEvidenceObservations } from './schema.ts'

/** A stored observation as a driver row, in the table's column order. */
function observation(id: string, sameItemAs: string | null = null) {
  const values: Record<string, unknown> = {
    id,
    batchId: 'batch',
    evidenceVersionId: 'version',
    page: 1,
    region: { kind: 'lines', from_line: 1, to_line: 2 },
    readings: {},
    visibleCount: 2,
    status: 'active',
    supersedesObservationId: null,
    origin: 'agent',
    agentSessionId: 'session',
    operatorEdited: false,
    revision: '9007199254740993',
    sameItemAs,
    createdAt: '2026-01-01 00:00:00+00',
  }
  return Object.keys(getTableColumns(captureEvidenceObservations)).map(
    (name) => values[name] ?? null,
  )
}

type Member = [lotId: string, observationId: string, status: 'active' | 'suggested']

async function read(observations: unknown[][], members: Member[]) {
  const { pool } = fakePool([
    { match: 'from "capture_lot_evidence_observation"', reply: () => members },
    { match: 'from "capture_evidence_observation"', reply: () => observations },
  ])
  return readEvidenceObservations(pool as unknown as PoolClient, 'batch')
}

describe('evidence-observation-read.service', () => {
  test('an observation names the lot it is active in and those it is suggested for', async () => {
    const result = await read(
      [observation('a'), observation('b'), observation('c')],
      [
        ['lot-1', 'a', 'active'],
        ['lot-1', 'b', 'suggested'],
        ['lot-2', 'a', 'suggested'],
        ['lot-2', 'b', 'suggested'],
      ],
    )

    assert.deepEqual(
      result.observations.map((item) => [item.id, item.lot_id, item.suggested_lot_ids]),
      [
        ['a', 'lot-1', ['lot-2']],
        ['b', null, ['lot-1', 'lot-2']],
        ['c', null, []],
      ],
    )
    assert.deepEqual([...result.activeByLot], [['lot-1', ['a']]])
    assert.strictEqual(result.observations[0]!.revision, '9007199254740993')
  })

  test('memberships of an observation on removed evidence are left out', async () => {
    const result = await read(
      [observation('kept')],
      [
        ['lot-1', 'kept', 'active'],
        ['lot-1', 'removed', 'active'],
        ['lot-2', 'removed', 'suggested'],
      ],
    )

    assert.deepEqual([...result.activeByLot], [['lot-1', ['kept']]])
  })

  test('a same-item mark counts only while both are in one lot, or both in none', async () => {
    const marked = async (members: Member[]) => {
      const { observations } = await read([observation('a'), observation('b', 'a')], members)
      return observations[1]!.same_item_as
    }

    assert.strictEqual(
      await marked([
        ['lot-1', 'a', 'active'],
        ['lot-1', 'b', 'active'],
      ]),
      'a',
    )
    assert.isUndefined(
      await marked([
        ['lot-1', 'a', 'active'],
        ['lot-2', 'b', 'active'],
      ]),
    )
    assert.isUndefined(
      await marked([
        ['lot-1', 'a', 'suggested'],
        ['lot-1', 'b', 'active'],
      ]),
    )
    assert.strictEqual(await marked([]), 'a')
  })

  test('a group whose first observation is on removed evidence shows under the oldest left', async () => {
    const { observations } = await read(
      [observation('b', 'removed'), observation('c', 'removed'), observation('d', 'removed')],
      [
        ['lot-1', 'removed', 'active'],
        ['lot-1', 'b', 'active'],
        ['lot-1', 'c', 'active'],
        ['lot-2', 'd', 'active'],
      ],
    )

    assert.deepEqual(
      observations.map((item) => item.same_item_as),
      [undefined, 'b', undefined],
    )
  })
})
