import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import {
  currentReviews,
  deploymentBinding,
  requireReviews,
  stockDetailsDeployed,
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

    assert.isTrue(await deployed())
    Object.assign(batch.tables.executor_deployment![0]!, {
      capability: 'owned-fake-effects/4',
      build: 'bench-effects/4',
    })
    assert.isFalse(await deployed())
    batch.config.deploymentId = undefined
    assert.isFalse(await deployed())
  })
})
