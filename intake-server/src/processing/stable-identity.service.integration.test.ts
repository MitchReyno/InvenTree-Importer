import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, type TestContext } from 'vitest'
import { examineIdentity } from '@invimport/contracts/testing'
import { formedBatch, photoWithNote, settleClear } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { triggerExamine } from './examine-trigger.service.ts'
import { onLeadIdentity } from './stable-identity.service.ts'
import { lockCaptureForInputSettlement } from '#/capture/capture.service.ts'
import { lotGroupOf } from './lot-groups.service.ts'
import { leaveGroup } from './lot-work.service.ts'
import { decodeSessionInput } from './session-input.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'
import { startFreshEligibility } from './start-fresh-eligibility.service.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { staleReason } from '#test/support/relied-values.ts'
import { researchOutput, result, tools } from '#test/support/stage-outputs.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'

useSystemClock()

describe('a stable identity and its successors', () => {
  /**
   * The lead publishes the lot's current identity again, through its own tool: with these changes,
   * or read again with the same content.
   */
  async function republish(
    batch: Awaited<ReturnType<typeof formedBatch>>,
    lotId: string,
    change: object = { summary: 'Read again.' },
    says: { unchanged?: true } = {},
  ) {
    const identity = (await batch.identities(lotId)).at(-1)!
    const stored = await batch.fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    const lead = await running(batch.fixture, batch.leadAttempt)
    const published = await result(
      tools(batch).propose(lead, { proposal: { ...stored.rows[0].value, ...change } }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.strictEqual(published.unchanged, says.unchanged)
    return String(published.id)
  }

  /** The lot's identity revision, its Match outcome's, and how many searches it has asked for. */
  async function standing(batch: Awaited<ReturnType<typeof formedBatch>>, lotId: string) {
    const rows = await batch.fixture.db.pool.query<{
      identity: string
      outcome: string
      searches: string
    }>(
      `SELECT identity_revision::text AS identity, outcome_revision::text AS outcome,
         search_generation::text AS searches
       FROM processing_match WHERE lot_id=$1`,
      [lotId],
    )
    return rows.rows[0]
  }

  /** A batch whose LED lot the lead has since named as a 74HC00, its search settled. */
  async function named(t: TestContext) {
    const batch = await formedBatch(t)
    const led = await batch.lot('led 0603 red')
    const [observation] = led.evidence_observation_ids!
    const sources = [{ kind: 'evidence_observation', evidence_observation_id: observation }]
    const naming = (mpn: string, confidence = 'medium') => ({
      candidates: [{ mpn, manufacturer: 'Texas Instruments', confidence, sources }],
    })
    const nsn = { nsn: { value: '5962-01-234-5678', confidence: 'high', sources } }
    const identity = await republish(batch, led.id, naming('74HC00'))
    await settleClear(batch.fixture)
    return { batch, lotId: led.id, identity, naming, nsn, before: await standing(batch, led.id) }
  }

  test('an identity published again unchanged stores nothing, searches nothing and tells no one', async (t) => {
    const { batch, lotId, identity, naming, before } = await named(t)
    const rows = async () =>
      (
        await batch.fixture.db.pool.query<{ stored: string; told: string; messages: string }>(
          `SELECT (SELECT count(*) FROM processing_proposal)::text AS stored,
             (SELECT count(*) FROM agent_session_inbox)::text AS told,
             (SELECT count(*) FROM processing_message)::text AS messages`,
        )
      ).rows[0]
    const stored = await rows()
    const successors = await batch.successors(lotId)

    assert.strictEqual(await republish(batch, lotId, {}, { unchanged: true }), identity)

    assert.deepEqual(await rows(), stored)
    assert.deepEqual(await standing(batch, lotId), before)
    assert.deepEqual(await batch.successors(lotId), successors)
    // Another part is stored, and is a new revision.
    assert.notStrictEqual(await republish(batch, lotId, naming('74HCT00')), identity)
    await settleClear(batch.fixture)
    assert.strictEqual(
      (await standing(batch, lotId)).identity,
      String(BigInt(before.identity) + 1n),
    )
  })

  test('an identity saying the same with other evidence keeps its revision and outcome, and its stages start again from it', async (t) => {
    const { batch, lotId, identity, naming, before } = await named(t)
    const research = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
    const { manifest } = await inputOf(batch.fixture, research.attempt_id)
    // Research finished on the identity this one replaces.
    const token = await running(batch.fixture, research.attempt_id)
    const found = await result(
      tools(batch).propose(token, { proposal: researchOutput(lotId, manifest, {}) }),
    )
    assert.strictEqual(found.ok, true, JSON.stringify(found))
    await batch.fixture.db.pool.query("UPDATE processing_attempt SET state='ready' WHERE id=$1", [
      research.attempt_id,
    ])
    await batch.fixture.db.pool.query("UPDATE processing_job SET state='ready' WHERE id=$1", [
      research.job_id,
    ])

    const next = await republish(batch, lotId, naming('74HC00', 'high'))
    await settleClear(batch.fixture)

    const after = await standing(batch, lotId)
    assert.deepEqual([after.identity, after.outcome], [before.identity, before.outcome])
    assert.notStrictEqual(after.searches, before.searches)
    assert.strictEqual(await staleReason(batch, identity), 'source_superseded')
    assert.strictEqual(await staleReason(batch, String(found.id)), 'source_superseded')
    for (const row of await batch.successors(lotId)) {
      assert.strictEqual(row.attempt_state, 'queued', row.stage)
      assert.deepEqual(batch.pinned(row), [next], row.stage)
    }
  })

  test('a stale identity replaced by one saying the same keeps the revision and the outcome', async (t) => {
    const { batch, lotId, identity, before } = await named(t)
    await batch.fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'operator_correction')",
      [identity],
    )
    // The very same value: it is stored, since the one it repeats is no longer current.
    const next = await republish(batch, lotId, {})
    await settleClear(batch.fixture)

    assert.notStrictEqual(next, identity)
    const after = await standing(batch, lotId)
    assert.deepEqual([after.identity, after.outcome], [before.identity, before.outcome])
  })

  test('a stage stopped because its identity went stale starts again from one saying the same', async (t) => {
    const { batch, lotId, identity, before } = await named(t)
    await batch.fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'operator_correction')",
      [identity],
    )
    for (const row of await batch.successors(lotId)) {
      const turn = await runSessionTurn(batch.deps, row.attempt_id, new AbortController().signal)
      assert.strictEqual(turn, 'cancelled', row.stage)
    }
    const next = await republish(batch, lotId, {})
    await settleClear(batch.fixture)

    assert.strictEqual((await standing(batch, lotId)).outcome, before.outcome)
    for (const row of await batch.successors(lotId)) {
      assert.strictEqual(row.attempt_state, 'queued', `${row.stage} ${row.job_state}`)
      assert.deepEqual(batch.pinned(row), [next], row.stage)
    }
  })

  for (const state of ['failed', 'cancelled'] as const) {
    test(`Start fresh on a ${state} stage takes the identity that replaced its own and says the same`, async (t) => {
      const { batch, lotId, naming } = await named(t)
      const { fixture, batchId } = batch
      const prior = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
      // As a failed group's settlement, or the operator's cancel, ends the lot's work.
      await transaction(fixture.db.pool, async (client) => {
        const group = await lotGroupOf(client, prior.attempt_id)
        assert.ok(group)
        await leaveGroup(client, group, prior.job_id, state, state)
      })
      const next = await republish(batch, lotId, naming('74HC00', 'high'))
      await settleClear(fixture)

      const eligible = await transaction(fixture.api.pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return startFreshEligibility(client, fixture.config, [prior.job_id])
      })
      assert.deepEqual(eligible.get(prior.job_id), { allowed: true })
      const rows = await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM processing_job WHERE id=$1',
        [prior.job_id],
      )
      await replaceSession(fixture.api.pool, fixture.config, batchId, prior.job_id, 'fresh', {
        expected_capture_revision: (await batch.read()).revision,
        expected_revision: rows.rows[0].revision,
        attempt_id: prior.attempt_id,
      })
      const fresh = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
      assert.notStrictEqual(fresh.attempt_id, prior.attempt_id)
      assert.deepEqual(batch.pinned(fresh), [next])
    })
  }

  test('a new NSN alone keeps the revision, and Match decides the lot again', async (t) => {
    const { batch, lotId, nsn, before } = await named(t)
    await republish(batch, lotId, nsn)
    await settleClear(batch.fixture)

    const after = await standing(batch, lotId)
    assert.strictEqual(after.identity, before.identity)
    assert.strictEqual(after.outcome, String(BigInt(before.outcome) + 1n))
  })

  test('another candidate advances the revision, and the same ones in another order keep it', async (t) => {
    const { batch, lotId, naming, before } = await named(t)
    const both = [naming('74HC00'), naming('74HCT00')].flatMap((one) => one.candidates)
    await republish(batch, lotId, { candidates: both })
    const added = String(BigInt(before.identity) + 1n)
    assert.strictEqual((await standing(batch, lotId)).identity, added)
    await republish(batch, lotId, { candidates: both.toReversed() })
    assert.strictEqual((await standing(batch, lotId)).identity, added)
  })

  test('an identity changed and changed back advances twice', async (t) => {
    const { batch, lotId, naming, before } = await named(t)
    await republish(batch, lotId, naming('74HCT00'))
    await republish(batch, lotId, naming('74HC00'))
    assert.strictEqual(
      (await standing(batch, lotId)).identity,
      String(BigInt(before.identity) + 2n),
    )
  })

  test('Match queues a lot’s Research and Images, pinned to its stable identity', async (t) => {
    const { lot, successors, identities, pinned } = await formedBatch(t)
    for (const label of ['led 0603 red', '16 mhz crystal']) {
      const formed = await lot(label)
      const [identity] = await identities(formed.id)
      assert.strictEqual(identity.stale, null)
      const rows = await successors(formed.id)
      assert.deepEqual(
        rows.map((row) => [row.stage, row.job_state, row.attempt_state]),
        [
          ['images', 'queued', 'queued'],
          ['research', 'queued', 'queued'],
        ],
      )
      for (const row of rows) {
        assert.deepEqual(pinned(row), [identity.id])
      }
    }
  })

  test('a lot regrouped before its successors start supersedes them; Match queues fresh ones after the next identity', async (t) => {
    const { fixture, deps, batchId, leadJob, leadAttempt, lot, successors, identities, pinned } =
      await formedBatch(t)
    const led = await lot('led 0603 red')
    const before = await successors(led.id)
    // A later photo of the same reel joins the LED lot: its observation set changes.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    await settleClear(fixture)

    const [first, second] = await identities(led.id)
    assert.strictEqual(first.stale, 'lot_regrouped')
    assert.strictEqual(second.stale, null)
    const states = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id = ANY($1::uuid[]) ORDER BY id',
      [before.map((row) => row.attempt_id)],
    )
    assert.deepEqual(
      states.rows.map((row) => row.state),
      ['superseded', 'superseded'],
    )
    const after = await successors(led.id)
    for (const row of after) {
      assert.strictEqual(row.attempt_state, 'queued')
      assert.ok(!before.some((prior) => prior.attempt_id === row.attempt_id))
      assert.deepEqual(pinned(row), [second.id])
    }
    // The unchanged lot keeps its successors.
    const crystal = await lot('16 mhz crystal')
    assert.strictEqual((await identities(crystal.id)).length, 1)
  })

  test('a running successor is told about a revised identity, and starts again once Match settles', async (t) => {
    const { fixture, deps, batchId, leadJob, leadAttempt, lot, successors } = await formedBatch(t)
    const led = await lot('led 0603 red')
    const research = (await successors(led.id)).find((row) => row.stage === 'research')!
    // The Research session has started.
    await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
      research.attempt_id,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='running' WHERE attempt_id=$1",
      [research.attempt_id],
    )
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )

    const stopped = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [research.attempt_id],
    )
    assert.strictEqual(stopped.rows[0].state, 'superseded')
    const inbox = await fixture.db.pool.query<{ kind: string; payload: { fields: string[] } }>(
      'SELECT kind,payload FROM agent_session_inbox WHERE session_lineage_id=$1',
      [research.job_id],
    )
    // The new photo's observation and the re-stated identity both reach it.
    assert.deepEqual(
      inbox.rows.map((row) => row.kind),
      ['evidence', 'revision'],
    )
    assert.deepEqual(inbox.rows[1].payload.fields, ['identity'])
    await settleClear(fixture)
    const next = (await successors(led.id)).find((row) => row.stage === 'research')!
    assert.strictEqual(next.job_id, research.job_id)
    assert.notStrictEqual(next.attempt_id, research.attempt_id)
    assert.strictEqual(next.attempt_state, 'queued')
  })

  test('a queued successor whose pinned identity went stale is cancelled when it is claimed', async (t) => {
    const { fixture, deps, lot, successors, identities } = await formedBatch(t)
    const led = await lot('led 0603 red')
    const [identity] = await identities(led.id)
    const research = (await successors(led.id)).find((row) => row.stage === 'research')!
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'lot_regrouped')",
      [identity.id],
    )
    assert.strictEqual(
      await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
      'cancelled',
    )
    const after = (await successors(led.id)).find((row) => row.stage === 'research')!
    assert.strictEqual(after.attempt_state, 'cancelled')
  })

  test('an identity relying on an older observation set is stale and leads to no work', async (t) => {
    const { fixture, batchId, read, lot, successors } = await formedBatch(t)
    const led = await lot('led 0603 red')
    const searches = async () =>
      (
        await fixture.db.pool.query('SELECT 1 FROM processing_match_search WHERE lot_id=$1', [
          led.id,
        ])
      ).rowCount
    const before = await successors(led.id)
    const searched = await searches()
    // The lot is grouped again after the identity read it.
    await fixture.db.pool.query(
      'UPDATE capture_lot SET observation_set_version=observation_set_version+1 WHERE id=$1',
      [led.id],
    )
    const proposal = identityFor(led.id, led.observation_set_version!)
    const proposalId = (
      await fixture.db.pool.query<{ id: string }>(
        `SELECT p.id FROM processing_proposal p JOIN processing_attempt a ON a.id=p.attempt_id
       JOIN processing_job j ON j.id=a.job_id WHERE j.stage='examine' LIMIT 1`,
      )
    ).rows[0].id
    const outcome = await transaction(fixture.writer.pool, async (client) => {
      const capture = await lockCaptureForInputSettlement(client, fixture.config, batchId)
      return onLeadIdentity(client, capture.snapshot, proposal, proposalId)
    })
    assert.strictEqual(outcome, 'not_stable')
    const stale = await fixture.db.pool.query(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [proposalId],
    )
    assert.deepEqual(stale.rows, [{ reason: 'lot_regrouped' }])
    assert.strictEqual(await searches(), searched)
    assert.deepEqual(
      (await successors(led.id)).map((row) => row.attempt_id),
      before.map((row) => row.attempt_id),
    )
    assert.strictEqual((await read()).id, batchId)
  })

  test('a regroup and an identity racing for the lot: the identity waits, then sees the new set', async (t) => {
    const { fixture, batchId, lot, successors } = await formedBatch(t)
    const led = await lot('led 0603 red')
    const proposalId = (
      await fixture.db.pool.query<{ id: string }>(
        `SELECT p.id FROM processing_proposal p JOIN processing_attempt a ON a.id=p.attempt_id
       JOIN processing_job j ON j.id=a.job_id WHERE j.stage='examine' LIMIT 1`,
      )
    ).rows[0].id
    const proposal = identityFor(led.id, led.observation_set_version!)
    const regroup = await fixture.writer.pool.connect()
    try {
      await regroup.query('BEGIN')
      await lockCaptureForInputSettlement(regroup, fixture.config, batchId)
      await regroup.query(
        'UPDATE capture_lot SET observation_set_version=observation_set_version+1 WHERE id=$1',
        [led.id],
      )
      // The identity's transaction blocks on the capture lock the regroup holds.
      const identity = transaction(fixture.writer.pool, async (client) => {
        const capture = await lockCaptureForInputSettlement(client, fixture.config, batchId)
        return onLeadIdentity(client, capture.snapshot, proposal, proposalId)
      })
      await new Promise((resolve) => setTimeout(resolve, 200))
      await regroup.query('COMMIT')
      assert.strictEqual(await identity, 'not_stable')
    } finally {
      regroup.release()
    }
    // The earlier successors are untouched by the losing identity.
    assert.strictEqual((await successors(led.id)).length, 2)
  })

  const identityFor = (lotId: string, version: string) =>
    examineIdentity({
      subject_id: lotId,
      relies_on: {
        fields: ['markings', 'identity'],
        sources: [{ kind: 'observation_set', lot_id: lotId, version }],
      },
    })

  test('both successors of a native-agent/3 lot seal one settings read', async (t) => {
    const { lot, successors, identities, pinned } = await formedBatch(t, {
      profileId: 'native-agent/3',
    })
    const crystal = await lot('16 mhz crystal')
    const [identity] = await identities(crystal.id)
    const queued = await successors(crystal.id)
    assert.strictEqual(queued.length, 2)
    for (const row of queued) {
      assert.strictEqual(row.attempt_state, 'queued')
      assert.deepEqual(pinned(row), [identity.id])
    }
    const sealed = queued.map((row) => decodeSessionInput(row.input_bytes, row.input_digest))
    assert.strictEqual(new Set(sealed.map((input) => input.settings_revision)).size, 1)
    assert.strictEqual(new Set(sealed.map((input) => JSON.stringify(input.agent))).size, 1)
  })

  test('with no provider on, a stable identity stands and Match queues no successors', async (t) => {
    const batch = await formedBatch(t, {
      profileId: 'native-agent/3',
      // A save refuses a page with every provider off, so the rows are set directly.
      beforeMatch: async (fixture) => {
        await fixture.db.pool.query('UPDATE agent_provider_settings SET enabled=false')
        await fixture.db.pool.query('UPDATE agent_settings SET default_provider=NULL')
      },
    })
    const crystal = await batch.lot('16 mhz crystal')
    assert.deepEqual(await batch.successors(crystal.id), [])
    assert.deepEqual(
      (await batch.identities(crystal.id)).map((row) => row.stale),
      [null],
    )
  })

  test('a republished identity replaces a successor that has not started', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, lot, successors, pinned } = batch
    const led = await lot('led 0603 red')
    const before = await successors(led.id)
    const next = await republish(batch, led.id)
    await settleClear(fixture)
    const after = await successors(led.id)
    for (const row of after) {
      assert.ok(!before.some((prior) => prior.attempt_id === row.attempt_id))
      assert.deepEqual(pinned(row), [next])
    }
  })

  test('a republished identity stops both successors, and tells only the one that has sent its command', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, lot, successors } = batch
    const led = await lot('led 0603 red')
    const before = await successors(led.id)
    const research = before.find((row) => row.stage === 'research')!
    const images = before.find((row) => row.stage === 'images')!
    // Both claimed their first turn; Research still waits for a connection, Images has sent its
    // command to the VM.
    for (const [index, row, child] of [
      [6, research, 'none'],
      [7, images, 'vm'],
    ] as const) {
      await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
        row.attempt_id,
      ])
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='running',turn_count=1 WHERE attempt_id=$1",
        [row.attempt_id],
      )
      await fixture.db.pool.query(
        `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at,turn,turn_child,vm_command)
       VALUES($1,$2,$3,now(),1,$4,$5)
       ON CONFLICT (actor_id,slot_index) DO UPDATE SET attempt_id=EXCLUDED.attempt_id,
         claimed_at=EXCLUDED.claimed_at,turn=EXCLUDED.turn,turn_child=EXCLUDED.turn_child,
         vm_command=EXCLUDED.vm_command`,
        [fixture.identity.actor, index, row.attempt_id, child, child === 'vm' ? '{}' : null],
      )
    }
    await republish(batch, led.id)
    const stopped = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id = ANY($1::uuid[])',
      [[research.attempt_id, images.attempt_id]],
    )
    assert.deepEqual(
      stopped.rows.map((row) => row.state),
      ['superseded', 'superseded'],
    )
    const notices = async (lineage: string) =>
      (
        await fixture.db.pool.query<{ kind: string }>(
          'SELECT kind FROM agent_session_inbox WHERE session_lineage_id=$1',
          [lineage],
        )
      ).rows.map((row) => row.kind)
    assert.deepEqual(await notices(images.job_id), ['revision'])
    assert.deepEqual(await notices(research.job_id), [])
  })
})
