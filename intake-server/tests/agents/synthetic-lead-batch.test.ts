import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, onTestFinished, test } from 'vitest'
import { leadOn, photo } from '#test/support/synthetic-lead-batch.ts'

describe('synthetic-lead-batch', () => {
  test('a lead that moves a cited observation to another lot is told what that made stale', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'lead-batch-'))
    onTestFinished(() => rm(cwd, { recursive: true, force: true }))
    const { batch, turn } = leadOn([photo(1, 'LED 0603 red ×5'), photo(2, 'LED 0603 red ×5')], cwd)
    await turn()
    const settled = batch.summary()
    assert.deepEqual(settled.lots, ['L1: [photo1 photo2] at set 2'])
    assert.deepEqual(batch.pendingInbox(), [])
    const cited = batch.accepted[0].relies_on as {
      sources: { kind: string; evidence_observation_id: string; lot_id: string }[]
    }
    const moved = cited.sources.filter((source) => source.kind === 'evidence_observation')[1]
    const from = cited.sources.find((source) => source.kind === 'observation_set')!

    const read = await batch.call('read_batch', {})
    const reply = await batch.call('propose_lot', {
      base_revision: read.revision,
      label: 'Second LED',
      observation_ids: [moved.evidence_observation_id],
    })

    assert.strictEqual(reply.ok, true, JSON.stringify(reply))
    assert.deepEqual(batch.summary().lots, ['L1: [photo2] at set 3', 'L2: [photo1] at set 1'])
    assert.deepEqual(
      batch.summary().proposals,
      settled.proposals.map((proposal) => `${proposal} stale`),
    )
    // One notice for each proposal that cited it, from the lead's own session.
    const told = batch.pendingInbox().map(({ kind, payload }) => ({ kind, payload }))
    assert.strictEqual(told.length, settled.proposals.length)
    const named = told.map(({ payload }) => {
      const { fields, changes } = payload as {
        fields: string[]
        changes: Record<string, unknown>[]
      }
      return { fields, id: changes[1].proposal_id, kind: changes[1].proposal_kind }
    })
    assert.strictEqual(new Set(named.map((each) => each.id)).size, named.length)
    assert.sameDeepMembers(
      named.map(({ fields, kind }) => ({ fields, kind })),
      batch.accepted.map((proposal) => ({
        fields: (proposal.relies_on as { fields: string[] }).fields,
        kind: proposal.schema_version,
      })),
    )
    for (const { kind, payload } of told) {
      assert.strictEqual(kind, 'revision')
      const revision = payload as {
        source: { kind: string }
        changes: Record<string, unknown>[]
      }
      assert.strictEqual(revision.source.kind, 'session')
      assert.deepEqual(revision.changes[0], {
        kind: 'observation',
        observation_id: moved.evidence_observation_id,
        lot_from: from.lot_id,
        lot_to: reply.id,
      })
      assert.deepEqual(
        revision.changes.slice(1).map(({ kind, state, reason }) => ({ kind, state, reason })),
        [{ kind: 'proposal', state: 'stale', reason: 'evidence_removed' }],
      )
    }
  })
})
