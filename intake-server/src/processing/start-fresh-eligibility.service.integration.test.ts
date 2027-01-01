import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingFixture } from '#test/support/processing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { processingMediaFixture } from '#test/support/processing-media.ts'
import { transaction } from '#/db/database.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { readSessionHistory } from '#/agents/tools/history.service.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { processingService } from '#/processing/processing.service.ts'
import {
  failedStep,
  sessionChain,
  finishedSessions,
  holdSlot,
  list,
} from '#test/support/agent-session-rows.ts'
import type { Fixture } from '#test/support/lot-pipeline.ts'

useSystemClock()

describe('whether Start fresh is offered', () => {
  async function eligibility(f: Fixture, jobIds: string[], config = f.config) {
    return transaction(f.api.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      return startFreshEligibility(client, config, jobIds)
    })
  }

  test('Start fresh eligibility names each refusal the command makes before writing', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      const allowed = await sessionChain(f, capture, null, [failedStep])
      const running = await sessionChain(
        f,
        capture,
        capture.packetA,
        [{ path: ['running'], session: 'running' }],
        'images',
      )
      // An earlier attempt of this job still holds a slot until its worker is reaped.
      const reaping = await sessionChain(f, capture, capture.packetB, [
        { path: ['running', 'cancelled', 'superseded'], session: 'cancelling' },
        failedStep,
      ])
      await holdSlot(f, reaping.attempts[0])
      const counts = async () =>
        (
          await f.db.pool.query(
            'SELECT (SELECT count(*) FROM processing_attempt) AS attempts, (SELECT count(*) FROM command) AS commands, (SELECT count(*) FROM processing_input) AS inputs',
          )
        ).rows[0]
      const before = await counts()
      const results = await eligibility(f, [allowed.job, running.job, reaping.job])
      assert.deepEqual(results.get(allowed.job), { allowed: true, settings_revision: null })
      assert.deepEqual(results.get(running.job), {
        allowed: false,
        reason: 'session_not_replaceable',
        settings_revision: null,
      })
      assert.deepEqual(results.get(reaping.job), {
        allowed: false,
        reason: 'session_reap_pending',
        settings_revision: null,
      })
      // The preflight runs in a read-only transaction and writes nothing.
      assert.deepEqual(await counts(), before)

      const unconfigured = await eligibility(f, [allowed.job], { ...f.config, channelSecret: 'x' })
      assert.deepEqual(unconfigured.get(allowed.job), {
        allowed: false,
        reason: 'processing_channel_unconfigured',
        settings_revision: null,
      })

      // The Processing step card's job carries it, with no history open, beyond the Agents page.
      const other = await f.seedCapture()
      await finishedSessions(f, other, 51)
      assert.ok(!(await list(f)).sessions.some((row) => row.job_id === allowed.job))
      // Reads only; answering, which needs the capture lock, isn't exercised.
      const noAnswers = undefined as never
      const repository = processingService(
        f.api.pool,
        { ...f.config, channelSecret: 'x' },
        noAnswers,
      )
      const snapshot = await repository.read(capture.batch.id)
      const card = snapshot.jobs.find((job) => job.id === allowed.job)!
      assert.deepEqual(card.start_fresh, {
        allowed: false,
        reason: 'processing_channel_unconfigured',
        settings_revision: null,
      })
      const configured = await processingService(f.api.pool, f.config, noAnswers).read(
        capture.batch.id,
      )
      assert.deepEqual(configured.jobs.find((job) => job.id === allowed.job)!.start_fresh, {
        allowed: true,
        settings_revision: null,
      })
      const history = await readSessionHistory(f.api.pool, f.config, capture.batch.id, reaping.job)
      assert.deepEqual(history.session.start_fresh, {
        allowed: false,
        reason: 'session_reap_pending',
        settings_revision: null,
      })

      // A retired lot and an archived batch can't start again.
      await f.db.pool.query(
        'INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id) VALUES($1,$2,$3,$4)',
        [capture.batch.id, capture.packetB.id, capture.batch.revision, f.identity.actor],
      )
      const retired = await eligibility(f, [reaping.job])
      assert.deepEqual(retired.get(reaping.job), {
        allowed: false,
        reason: 'subject_retired',
        settings_revision: null,
      })
      await f.db.pool.query('UPDATE capture_batch SET archived=true WHERE id=$1', [
        capture.batch.id,
      ])
      const archived = await eligibility(f, [allowed.job])
      assert.deepEqual(archived.get(allowed.job), {
        allowed: false,
        reason: 'batch_archived',
        settings_revision: null,
      })
      const listed = await list(f, { batch_id: capture.batch.id })
      assert.deepEqual(listed.sessions.find((row) => row.job_id === allowed.job)!.start_fresh, {
        allowed: false,
        reason: 'batch_archived',
        settings_revision: null,
      })
    } finally {
      await f.dispose()
    }
  })

  test('Start fresh waits while a lot’s linked evidence is still preparing', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      const session = await sessionChain(f, capture, capture.packetA, [failedStep])
      const media = await processingMediaFixture(f, capture.batch.id)
      try {
        await media.upload(capture.packetA.id, 'Still decoding')
        const results = await eligibility(f, [session.job])
        assert.deepEqual(results.get(session.job), {
          allowed: false,
          reason: 'media_not_ready',
          settings_revision: null,
        })
      } finally {
        await media.dispose()
      }
    } finally {
      await f.dispose()
    }
  })

  test('a step whose provider was disabled after the attempt is refused, and the command agrees', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      // Interrupted, so an accepted replacement supersedes it.
      const session = await sessionChain(f, capture, null, [
        { path: ['running', 'interrupted'], session: 'resume_unavailable' },
      ])
      const native = { ...f.config, profileId: 'native-agent/3' as const }
      const selection = {
        provider: 'claude' as const,
        authentication: 'subscription' as const,
        model: 'sonnet',
      }
      await saveAgentSettings(
        f.api.pool,
        f.config,
        singleProvider({ expected_revision: '0', selection }),
      )
      assert.deepEqual((await eligibility(f, [session.job], native)).get(session.job), {
        allowed: true,
        // The saved settings it used, which a page compares with its own.
        settings_revision: '1',
      })
      // A save refuses a page with every provider off, so the rows are set directly.
      await f.db.pool.query('UPDATE agent_provider_settings SET enabled=false')
      await f.db.pool.query('UPDATE agent_settings SET default_provider=NULL')
      assert.deepEqual((await eligibility(f, [session.job], native)).get(session.job), {
        allowed: false,
        reason: 'agent_settings_required',
        settings_revision: '1',
      })
      // Superseding is the command's first write; this trigger makes any supersession fail loudly.
      await f.db.pool.query(`
      CREATE FUNCTION pg_temp_refuse_supersede() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.state='superseded' THEN RAISE EXCEPTION 'superseded_before_refusal'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER refuse_supersede BEFORE UPDATE OF state ON processing_attempt
        FOR EACH ROW EXECUTE FUNCTION pg_temp_refuse_supersede();`)
      const replacement = {
        expected_capture_revision: capture.batch.revision,
        expected_revision: '1',
        attempt_id: session.current,
      }
      try {
        // A tab that still shows Start fresh as allowed is refused with the same code, before the
        // command supersedes anything.
        await expect(
          replaceSession(
            f.api.pool,
            native,
            capture.batch.id,
            session.job,
            randomUUID(),
            replacement,
          ),
        ).rejects.toMatchObject({ code: 'agent_settings_required' })
        // Control: an accepted replacement does reach the supersession.
        await expect(
          replaceSession(
            f.api.pool,
            f.config,
            capture.batch.id,
            session.job,
            randomUUID(),
            replacement,
          ),
        ).rejects.toThrow(/superseded_before_refusal/)
      } finally {
        await f.db.pool.query(
          'DROP TRIGGER refuse_supersede ON processing_attempt; DROP FUNCTION pg_temp_refuse_supersede()',
        )
      }
      const prior = await f.db.pool.query('SELECT state FROM processing_attempt WHERE id=$1', [
        session.current,
      ])
      assert.strictEqual(prior.rows[0].state, 'interrupted')
    } finally {
      await f.dispose()
    }
  })

  test('an otherwise eligible session whose new input would be too large is refused', async () => {
    const { seedPhoto } = await import('#test/support/sessions.ts')
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      const session = await sessionChain(f, capture, null, [failedStep])
      let result = (await eligibility(f, [session.job])).get(session.job)
      assert.deepEqual(result, { allowed: true, settings_revision: null })
      // Photo notes are sealed into the lot's media manifest, which the input embeds, so the input
      // passes its limit while the media manifest and the capture stay within theirs.
      for (let index = 0; index < 40 && result?.allowed; index++) {
        const photo = await seedPhoto(
          f,
          capture.batch.id,
          { width: 10, height: 10 },
          `Photo ${index}`,
        )
        await f.db.pool.query(
          `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
         VALUES(gen_random_uuid(),$1,$2,$3,true,1,$4)`,
          [capture.batch.id, photo.evidence, capture.packetA.id, f.identity.actor],
        )
        await f.db.pool.query(
          `INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id)
         VALUES(gen_random_uuid(),$1,$2,1,repeat('n',8000),$3)`,
          [capture.batch.id, photo.evidence, f.identity.actor],
        )
        result = (await eligibility(f, [session.job])).get(session.job)
      }
      assert.deepEqual(result, {
        allowed: false,
        reason: 'processing_input_capacity',
        settings_revision: null,
      })
    } finally {
      await f.dispose()
    }
  })

  test('a stale pinned identity makes Start fresh wait', async (t) => {
    const { formedBatch } = await import('#test/support/lot-pipeline.ts')
    const { fixture, lot, successors, identities } = await formedBatch(t)
    const formed = await lot('led 0603 red')
    const [identity] = await identities(formed.id)
    const prior = (await successors(formed.id)).find((row) => row.stage === 'research')!
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='resume_unavailable' WHERE attempt_id=$1",
      [prior.attempt_id],
    )
    await fixture.db.pool.query("UPDATE processing_attempt SET state='interrupted' WHERE id=$1", [
      prior.attempt_id,
    ])
    const check = () =>
      transaction(fixture.api.pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return startFreshEligibility(client, fixture.config, [prior.job_id])
      })
    // The successor was queued with the identity pinned; while it is current, replacing is fine.
    const pinned = await fixture.db.pool.query<{ manifest_bytes: Buffer }>(
      `SELECT i.manifest_bytes FROM processing_input i
       JOIN processing_attempt a ON a.input_id=i.id WHERE a.id=$1`,
      [prior.attempt_id],
    )
    assert.ok(pinned.rows[0].manifest_bytes.toString().includes(identity.id))
    assert.deepEqual((await check()).get(prior.job_id), { allowed: true, settings_revision: null })
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'lot_regrouped')",
      [identity.id],
    )
    assert.deepEqual((await check()).get(prior.job_id), {
      allowed: false,
      reason: 'identity_waiting',
      settings_revision: null,
    })
  })
})
