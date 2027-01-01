import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import type { StockDeployment } from '#/execution/source.service.ts'
import {
  currentReviews,
  deploymentBinding,
  requireReviews,
  stockDetailsDeployed,
  stockPlan,
  type ManualConfig,
} from './authority.service.ts'
import { fakeManualBatch } from '#test/support/fake-manual-batch.ts'
import type { ManualMaterial } from './model.ts'

function subject(subjectId: string, facts: string) {
  const bytes = Buffer.from(facts)
  return { subjectId, bytes, digest: sha256(bytes), factDigest: sha256(bytes) }
}

const material = (fields: object) => fields as unknown as ManualMaterial

/** Retained reviews by subject, newest first, as the repository orders them. */
function reviews(rows: Record<string, [id: string, facts: string, digest?: Buffer][]>) {
  const { pool } = fakePool([
    {
      match: 'from "manual_review"',
      reply: ([, subjectId]) =>
        (rows[subjectId as string] ?? []).map(([id, facts, digest]) => [
          id,
          Buffer.from(facts),
          digest ?? sha256(facts),
        ]),
    },
  ])
  return pool as unknown as PoolClient
}

describe('authority.service', () => {
  test('a subject is reviewed only by a review of exactly its present facts', async () => {
    const subjects = [subject('lot', 'now'), subject('part', 'same')]
    const client = reviews({
      lot: [
        ['newer', 'before'],
        ['match', 'now'],
        ['older', 'now'],
      ],
      part: [['stale', 'other']],
    })
    const found = await currentReviews(client, 'batch', material({ subjects }))

    assert.deepEqual(found, [
      { subjectId: 'lot', reviewId: 'match', digest: sha256('now').toString('hex') },
    ])
    expect(() => requireReviews(material({ subjects }), found)).toThrow('current_review_required')
    requireReviews(material({ subjects: subjects.slice(0, 1) }), found)
  })

  test('a review whose bytes were altered is refused, not skipped', async () => {
    const subjects = [subject('lot', 'now')]
    const client = reviews({ lot: [['bad', 'before', sha256('other')]] })

    await expect(currentReviews(client, 'batch', material({ subjects }))).rejects.toThrow(
      'retained_bytes_corrupt',
    )
  })

  test('a stock plan carries each lot and refuses one with no existing Part', () => {
    const binding = {
      deploymentId: 'deployment',
      epoch: 'epoch',
      targetId: 'target',
      contextId: 'context',
      continuity: 'kept',
      build: 'bench-stock/1',
      capability: 'owned-fake-stock/1',
    } as unknown as StockDeployment
    const effect = {
      lot_id: 'lot',
      contribution_key: 'contribution',
      part_id: '9',
      location_id: null,
      quantity: '10',
      barcode: 'code',
    }
    const plan = stockPlan(binding, 'source', 'key', material({ effects: [effect] }))

    assert.include(plan, { version: 'bench-stock-plan/1', sourceId: 'source', epoch: 'epoch' })
    assert.deepEqual(plan.operations, [
      {
        operationKey: 'lot',
        contributionKey: 'contribution',
        part: '9',
        location: null,
        quantity: '10',
        barcode: 'code',
      },
    ])
    expect(() =>
      stockPlan(binding, 'source', 'key', material({ effects: [{ ...effect, part_id: null }] })),
    ).toThrow('unsupported_part_creation')
  })

  test('without a deployment and a read origin nothing is looked up', async () => {
    const { pool, queries } = fakePool([])
    const client = pool as unknown as PoolClient
    const config = { targetId: 'target', targetContextId: 'context' } as ManualConfig

    assert.isNull(await deploymentBinding(client, { ...config, deploymentId: 'deployment' }))
    assert.isNull(await deploymentBinding(client, { ...config, readOrigin: 'http://127.0.0.1' }))
    assert.deepEqual(queries, [])
  })

  test('stock details are deployed only by a capability that applies them', async () => {
    const batch = fakeManualBatch()
    const deployed = () => stockDetailsDeployed(batch.config)(batch.client)

    assert.isFalse(await deployed())
    Object.assign(batch.tables.executor_deployment![0]!, {
      capability: 'owned-fake-effects/5',
      build: 'bench-effects/5',
    })
    assert.isTrue(await deployed())
    batch.config.deploymentId = undefined
    assert.isFalse(await deployed())
  })
})
