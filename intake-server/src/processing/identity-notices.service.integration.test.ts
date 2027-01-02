import { randomUUID } from 'node:crypto'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import {
  acknowledgeInbox,
  citations,
  heldLots,
  researchOutput,
  result,
  revisions,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { inputOf, running } from '#test/support/stage-sessions.ts'
import { recordingScheduler } from '#test/support/continuation.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { transaction } from '#/db/database.ts'
import { HOLD_OVER } from './identity-notices.service.ts'
import { applyPendingIdentityWork } from './match/identity-work.service.ts'
import { identitySources, markModesContinued } from './match/modes.service.ts'
import { publishIdentity } from '#test/support/value-notices.ts'

useSystemClock()

const LED = { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' }
const OTHER = { mpn: 'LTST-C191KGKT', manufacturer: 'Lite-On' }

/**
 * A Research group of two lots, one of them named, which has had a turn and read its inbox. With
 * `started` false it has had none, and its lot keeps the identity the group was sealed with.
 */
async function group(t: TestContext, started = true) {
  const batch = await formedBatch(t, { lotsPerSession: { research: 2, images: 2 } })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  if (started) {
    await publishIdentity(batch, await ledLot(batch), LED)
    await settleClear(fixture)
  }
  const research = await stageJob(batch, 'led 0603 red', 'research')
  const peer = await stageJob(batch, '16 mhz crystal', 'research')
  assert.strictEqual(research.attemptId, peer.attemptId)
  const lotId = research.lot.id
  const generation = async () => {
    const rows = await pool.query<{ generation: string }>(
      'SELECT search_generation::text AS generation FROM processing_match WHERE lot_id=$1',
      [lotId],
    )
    return Number(rows.rows[0].generation)
  }
  if (started) {
    await acknowledgeInbox(batch, research.attemptId)
    await pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      research.attemptId,
    ])
  }
  const first = await generation()
  const seen = await pool.query<{ id: string }>('SELECT id FROM agent_session_inbox')
  const before = seen.rows.map((row) => row.id)

  /** The holds and decisions sent since, in order, each with how many searches after the first. */
  const sent = async (of = lotId) => {
    const rows = await pool.query<{ key: string }>(
      `SELECT x.idempotency_key AS key FROM agent_session_inbox x
       WHERE x.id <> ALL($1::uuid[]) AND split_part(x.idempotency_key,':',2)=$2
         AND x.session_lineage_id IN ($3, (SELECT lineage_id FROM processing_lot_group WHERE attempt_id=$4))
         AND split_part(x.idempotency_key,':',1) IN ('identity_hold','identity_decision','match')
       ORDER BY x.created_at, x.seq`,
      [before, of, of === lotId ? research.jobId : peer.jobId, research.attemptId],
    )
    return rows.rows.map(({ key }) => {
      const [kind, , at, cause] = key.split(':')
      const after = Number(at) - first
      return kind === 'identity_hold' ? `${cause} hold +${after}` : `${kind} +${after}`
    })
  }
  return {
    batch,
    lotId,
    research,
    sent,
    peer: peer.lot.id,
    /** The operator draws the lot's region again, which stales its identity. */
    correct: async () => {
      const snapshot = await snapshotOf(fixture, batchId)
      const lot = snapshot.lots.find((item) => item.id === lotId)!
      const observation = snapshot.evidence_observations.find(
        (item) => item.id === lot.evidence_observation_ids[0],
      )!
      assert.ok(observation.region.kind === 'pixels')
      await edit(fixture, batchId, {
        kind: 'observation',
        observation_id: observation.id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: { ...observation.region, width: observation.region.width - 1 },
      })
    },
    name: async (candidate: typeof LED, more: object = {}) =>
      publishIdentity(batch, await ledLot(batch), candidate, more),
    /** The lead publishes the lot's identity again with only its summary changed. */
    nameAgain: async () => {
      const rows = await pool.query<{ value: Record<string, unknown> }>(
        `SELECT convert_from(p.value_bytes,'UTF8')::jsonb AS value FROM processing_proposal p
         JOIN processing_match m ON convert_from(m.identity_bytes,'UTF8')::jsonb->>'proposal_id'=p.id::text
         WHERE m.lot_id=$1`,
        [lotId],
      )
      const lead = await running(fixture, batch.leadAttempt)
      const proposal = { ...rows.rows[0].value, summary: 'Looked at again.' }
      const published = await result(tools(batch).propose(lead, { proposal }))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    },
    settle: () => settleClear(fixture),
    check: () => fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lotId] }),
    membership: async () => {
      const rows = await pool.query<{ state: string }>(
        'SELECT state FROM processing_attempt_lot WHERE attempt_id=$1 AND job_id=$2',
        [research.attemptId, research.jobId],
      )
      return rows.rows[0]?.state
    },
  }
}

describe('what a group is told while its lot’s identity changes', () => {
  test('a correction holds its lot once, and the same identity again lets it go on', async (t) => {
    const { batch, research, correct, name, settle, sent, peer, membership } = await group(t)
    await correct()
    assert.deepEqual(await sent(), ['stale hold +0'])
    await correct()
    assert.deepEqual(await sent(), ['stale hold +0'])

    await name(LED)
    await settle()

    // Match keeps its outcome, and continues the lot's unfinished work with an item of its own.
    assert.deepEqual(await sent(), ['stale hold +0', 'identity_decision +1', 'match +1'])
    const answers = await batch.fixture.db.pool.query<{ reason: string }>(
      `SELECT payload->>'reason' AS reason FROM agent_session_inbox
       WHERE session_lineage_id=$1 AND split_part(idempotency_key,':',1) IN ('identity_decision','match')
       ORDER BY seq DESC LIMIT 2`,
      [research.jobId],
    )
    for (const { reason } of answers.rows) {
      assert.include(reason, HOLD_OVER)
    }
    assert.strictEqual(answers.rows.length, 2)
    assert.strictEqual(await membership(), 'active')
    assert.deepEqual(await sent(peer), [], 'the group’s other lot works on')
    // A later correction is a new hold, since the first was answered.
    await correct()
    assert.deepEqual(await sent(), [
      'stale hold +0',
      'identity_decision +1',
      'match +1',
      'stale hold +1',
    ])
  })

  test('a correction then another identity is one hold, which Match’s item answers', async (t) => {
    const { correct, name, settle, sent, membership } = await group(t)
    await correct()
    await name(OTHER)
    assert.deepEqual(await sent(), ['stale hold +0'])

    await settle()

    assert.deepEqual(await sent(), ['stale hold +0', 'match +1'])
    assert.strictEqual(await membership(), 'active')
  })

  test('a correction while the same identity is searched again is answered only by the next one', async (t) => {
    const { correct, name, settle, sent } = await group(t)
    await name(LED, { summary: 'Red LEDs, looked at again.' })
    assert.deepEqual(await sent(), [])
    await correct()
    assert.deepEqual(await sent(), ['stale hold +1'])
    await settle()
    assert.notInclude(await sent(), 'identity_decision +1')

    await name(LED)

    assert.deepEqual((await sent()).at(-1), 'identity_decision +2')
  })

  test('a correction while another identity is searched adds no hold to the one its search sent', async (t) => {
    const { correct, name, settle, sent } = await group(t)
    await name(OTHER)
    assert.deepEqual(await sent(), ['search hold +1'])
    await correct()
    await settle()
    assert.deepEqual(
      (await sent()).filter((item) => item.includes('hold')),
      ['search hold +1'],
    )

    await name(LED)

    assert.deepEqual((await sent()).at(-1), 'search hold +2')
  })

  test('a search that leaves the identity as it is neither holds the lot nor asks for a decision', async (t) => {
    const { check, settle, sent } = await group(t)
    assert.strictEqual((await check()).status, 202)
    assert.deepEqual(await sent(), [])
    await settle()
    assert.deepEqual(await sent(), ['match +1'])
  })

  test('a second search of an identity the session has not read yet promises nothing before Match’s item', async (t) => {
    const { name, check, settle, sent } = await group(t)
    await name(OTHER)
    assert.strictEqual((await check()).status, 202)
    assert.deepEqual(await sent(), ['search hold +1'])

    await settle()

    assert.deepEqual(await sent(), ['search hold +1', 'match +2'])
  })

  test('a lot whose group has had no turn is told of an identity that replaced its own', async (t) => {
    const { nameAgain, settle, sent, membership } = await group(t, false)
    await nameAgain()
    assert.deepEqual(await sent(), ['identity_decision +1'])
    await settle()
    assert.strictEqual(await membership(), 'active')
  })

  /** The lot's Research input, pinned to the identity the lot has now. */
  async function manifestNow({ batch, lotId, research }: Awaited<ReturnType<typeof group>>) {
    const { manifest } = await inputOf(batch.fixture, research.attemptId)
    const sources = await transaction(batch.fixture.db.pool, (client) =>
      identitySources(client, lotId),
    )
    return { ...manifest, pinned_proposal_ids: [...sources] }
  }

  test('an amendment holds the lot in Images’ group, and not in the group of the session that gave it', async (t) => {
    const setup = await group(t)
    const { batch, lotId, research, settle } = setup
    const { fixture } = batch
    const images = await stageJob(batch, 'led 0603 red', 'images')
    const token = await acknowledgeInbox(batch, research.attemptId)
    const { note, reliesOn } = citations((await manifestNow(setup)) as never)
    const heldBefore = await heldLots(fixture, images.attemptId)
    const amended = await result(
      tools(batch).propose(token, {
        proposal: {
          schema_version: 'research-identity/1',
          subject_id: lotId,
          summary: 'Its house number.',
          sources: [note],
          relies_on: reliesOn,
          resolution: 'resolved',
          mpn: LED.mpn,
          mpn_evidence: { confidence: 'medium', sources: [note] },
          aliases: [
            { value: 'HOUSE-1', kind: 'house_number', sources: [note], confidence: 'medium' },
          ],
        },
      }),
    )
    assert.ok(amended.ok, JSON.stringify(amended))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])

    assert.deepEqual(await setup.sent(), [])
    assert.deepEqual(await heldLots(fixture, images.attemptId), [...heldBefore, lotId])
    await settle()
    assert.strictEqual(await setup.membership(), 'active')
  })

  test('an idle session is not woken by a hold, and is once its lot can go on', async (t) => {
    const { batch, research, correct, name, settle } = await group(t)
    const { fixture } = batch
    const { pool } = fixture.db
    await acknowledgeInbox(batch, research.attemptId)
    // Its turn worked in the modes it acknowledged, and ended with nothing left to do.
    await transaction(pool, (client) => markModesContinued(client, research.attemptId))
    await pool.query("UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1", [
      research.attemptId,
    ])
    const woken = async () => {
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      return enqueued.includes(research.attemptId)
    }
    assert.isFalse(await woken(), 'with nothing to tell it')
    await correct()
    assert.isFalse(await woken(), 'while its lot is held')
    await name(OTHER)
    assert.isFalse(await woken(), 'while Match searches')
    await settle()
    assert.isTrue(await woken())
  })

  test('an output left undecided at one change is listed again at the next', async (t) => {
    const setup = await group(t)
    const { batch, lotId, research, name, settle } = setup
    const token = await acknowledgeInbox(batch, research.attemptId)
    const published = await result(
      tools(batch).propose(token, {
        proposal: researchOutput(lotId, (await manifestNow(setup)) as never),
      }),
    )
    assert.ok(published.ok, JSON.stringify(published))
    const listed = async () =>
      (await revisions(batch.fixture, research.jobId))
        .at(-1)!
        .changes!.flatMap((change) => (change.kind === 'proposal' ? [change.proposal_id] : []))

    for (const candidate of [OTHER, LED]) {
      await name(candidate)
      await settle()
      assert.deepEqual(await listed(), [published.id])
      await acknowledgeInbox(batch, research.attemptId)
    }
  })

  test('evidence removed from under a lot’s identity holds the lot', async (t) => {
    const { batch, lotId, sent } = await group(t)
    const { fixture, batchId } = batch
    const snapshot = await snapshotOf(fixture, batchId)
    const [observation] = snapshot.lots.find((item) => item.id === lotId)!.evidence_observation_ids
    const version = snapshot.evidence_observations.find((item) => item.id === observation)!
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
       JOIN media_version v ON v.batch_id=b.batch_id WHERE v.id=$1`,
      [version.evidence_version_id],
    )
    await confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    assert.deepEqual(await sent(), ['stale hold +0'])
  })
})
