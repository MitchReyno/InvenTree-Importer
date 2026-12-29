import { useSystemClock } from '#test/support/clocks.ts'
// The identity basis: what of an observation it keeps, and that the check and the operator's stale
// write agree on what changes it.
import { assert, describe, test, type TestContext } from 'vitest'
import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { stageJob } from '#test/support/stage-outputs.ts'
import { transaction } from '#/db/database.ts'
import {
  insertIdentityBasis,
  selectProposalsOnSetsHolding,
  observationContentSql,
  selectFailingProposals,
} from './inputs.repository.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'
import { inputOf } from '#test/support/stage-sessions.ts'

useSystemClock()

const LOT = '16 mhz crystal'
type Batch = Awaited<ReturnType<typeof formedBatch>>

async function identified(t: TestContext) {
  const batch = await formedBatch(t)
  const research = await stageJob(batch, LOT, 'research')
  const { manifest } = await inputOf(batch.fixture, research.attemptId)
  const id = research.lot.evidence_observation_ids![0]
  return { batch, lot: research.lot, identity: manifest.pinned_proposal_ids[0], id }
}

async function observationOf(batch: Batch, id: string) {
  const snapshot = await snapshotOf(batch.fixture, batch.batchId)
  return snapshot.evidence_observations!.find((item) => item.id === id)!
}

function digestOf(client: PoolClient, id: string) {
  return client
    .query<{ content: string }>(
      `SELECT ${observationContentSql('o')} AS content
       FROM capture_evidence_observation o WHERE o.id=$1`,
      [id],
    )
    .then((rows) => rows.rows[0].content)
}

/** Whether the basis check fails the proposal, whatever stale rows it has. */
async function fails(client: PoolClient, proposal: string) {
  const rows = await selectFailingProposals(client, null, [proposal], false)
  return rows.rows.some((row) => row.id === proposal)
}

describe('inputs.repository identity basis', () => {
  test('a published identity keeps the readings and region of each member and cited observation', async (t) => {
    const { batch, lot, identity, id } = await identified(t)
    const kept = await batch.fixture.db.pool.query(
      'SELECT members, cited FROM processing_identity_basis WHERE proposal_id=$1',
      [identity],
    )
    const stored = await batch.fixture.db.pool.query<{ content: string }>(
      `SELECT '{"region": ' || region::text || ', "readings": ' || readings::text || '}' AS content
       FROM capture_evidence_observation WHERE id=$1`,
      [id],
    )
    const content = createHash('sha256').update(stored.rows[0].content, 'utf8').digest('hex')
    assert.deepEqual(kept.rows, [
      { members: { [lot.id]: [{ id, content }] }, cited: [{ id, content }] },
    ])
  })

  const CHANGES: [string, string, boolean][] = [
    ['a count', 'visible_count=77', false],
    ['the operator’s mark and a revision', 'operator_edited=true, revision=revision+1', false],
    ['the same reading written again', 'readings=(readings::text)::jsonb', false],
    ['a marking', `readings=jsonb_set(readings,'{markings,0}','"16 MHz µ"')`, true],
    ['another marking', `readings=jsonb_insert(readings,'{markings,0}','"ECS"')`, true],
    ['the label text', `readings=readings || '{"text":"16 MHz"}'`, true],
    ['how the source was read', `readings=readings || '{"source_kind":"label"}'`, true],
    ['the reading’s confidence', `readings=readings || '{"confidence":"low"}'`, true],
    ['the region’s width', `region=jsonb_set(region,'{width}','7')`, true],
    ['the region’s place', `region=jsonb_set(region,'{x}','7')`, true],
  ]
  test('only a change to the readings or the region fails the check', async (t) => {
    const { batch, identity, id } = await identified(t)
    for (const [what, set, changes] of CHANGES) {
      await transaction(batch.fixture.db.pool, async (client) => {
        await client.query('SAVEPOINT unchanged')
        assert.strictEqual(await fails(client, identity), false, what)
        await client.query(`UPDATE capture_evidence_observation SET ${set} WHERE id=$1`, [id])
        assert.strictEqual(await fails(client, identity), changes, what)
        await client.query('ROLLBACK TO SAVEPOINT unchanged')
      })
    }
  })

  test('a cited observation is checked beside the members', async (t) => {
    const { batch, lot } = await identified(t)
    const led = await batch.lot('led 0603 red')
    // A facts record keeps no basis of its own; this one cites the LED's observation. Given the
    // crystal's members, only what it cites ties it to the LED.
    const facts = await batch.fixture.db.pool.query<{ id: string }>(
      `SELECT p.id FROM processing_proposal p
       WHERE p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object(
               'kind','evidence_observation','evidence_observation_id',$1::text))
         AND NOT EXISTS (SELECT 1 FROM processing_identity_basis b WHERE b.proposal_id=p.id)`,
      [led.evidence_observation_ids![0]],
    )
    const [{ id: proposal }] = facts.rows
    await transaction(batch.fixture.db.pool, async (client) => {
      await insertIdentityBasis(client, lot.id, proposal, batch.batchId, [])
      assert.strictEqual(await fails(client, proposal), false)
      const correct = (set: string) =>
        client.query(`UPDATE capture_evidence_observation SET ${set} WHERE id=$1`, [
          led.evidence_observation_ids![0],
        ])
      await correct('visible_count=77, revision=revision+1')
      assert.strictEqual(await fails(client, proposal), false)
      await correct(`region=jsonb_set(region,'{x}','7')`)
      assert.strictEqual(await fails(client, proposal), true)
    })
  })

  test('an identity rests on the observations its lot had, not on one that joined since', async (t) => {
    const { batch, lot, identity, id } = await identified(t)
    const [joined] = (await batch.lot('led 0603 red')).evidence_observation_ids!
    await transaction(batch.fixture.db.pool, async (client) => {
      const holding = async (observation: string) => {
        const found = await selectProposalsOnSetsHolding(client, [identity], [observation])
        return found.rows.map((row) => row.id)
      }
      const cites = await client.query(
        `SELECT 1 FROM processing_proposal WHERE id=$1 AND relies_on->'sources' @>
           jsonb_build_array(jsonb_build_object('kind','observation_set','lot_id',$2::text))`,
        [identity, lot.id],
      )
      assert.strictEqual(cites.rowCount, 1)
      await client.query(
        `INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'lot_regrouped')`,
        [identity],
      )
      await client.query(
        'DELETE FROM capture_lot_evidence_observation WHERE evidence_observation_id=$1',
        [joined],
      )
      await client.query(
        `INSERT INTO capture_lot_evidence_observation(batch_id,lot_id,evidence_observation_id,revision)
         VALUES ($1,$2,$3,1)`,
        [batch.batchId, lot.id, joined],
      )
      assert.deepEqual(await holding(id), [identity])
      assert.deepEqual(await holding(joined), [])
    })
  })

  test('the operator’s stale write and the kept digest call the same edits a change', async (t) => {
    const { batch, id } = await identified(t)
    const { fixture, batchId } = batch
    const first = await observationOf(batch, id)
    assert.ok(first.region.kind === 'pixels')
    const { markings } = first.readings
    const edits: [string, Record<string, unknown>][] = [
      ['a count', { visible_count: 12 }],
      ['the agent’s reading given again without its level', { readings: { markings } }],
      ['the same reading again', { readings: { markings } }],
      ['a marking in another script', { readings: { markings: ['16 МГц 𝄞'] } }],
      ['a label text', { readings: { markings: ['16 МГц 𝄞'], text: 'Line one\nLine "two"' } }],
      [
        'the keys in another order',
        { readings: { text: 'Line one\nLine "two"', markings: ['16 МГц 𝄞'] } },
      ],
      ['a reading and a count', { readings: { markings: [] }, visible_count: 13 }],
      ['a region', { region: { ...first.region, width: first.region.width - 1 } }],
      ['the region again', {}],
      ['no count', { visible_count: null }],
    ]
    let changed = 0
    for (const [what, values] of edits) {
      const before = await observationOf(batch, id)
      const was = await transaction(fixture.db.pool, (client) => digestOf(client, id))
      const events =
        'SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 ORDER BY seq'
      const sent = (await fixture.db.pool.query(events, [batch.leadJob])).rows.length
      await edit(fixture, batchId, {
        kind: 'observation',
        observation_id: id,
        evidence_version_id: before.evidence_version_id,
        page: before.page,
        region: before.region,
        ...values,
      })
      const now = await transaction(fixture.db.pool, (client) => digestOf(client, id))
      const told = (
        await fixture.db.pool.query<{ payload: { changes: { kind: string }[] } }>(events, [
          batch.leadJob,
        ])
      ).rows.slice(sent)
      const stales = told.some((item) =>
        item.payload.changes.some((change) => ['reading', 'region'].includes(change.kind)),
      )
      assert.strictEqual(stales, now !== was, what)
      changed += stales ? 1 : 0
    }
    assert.strictEqual(changed, 5)
  })
})
