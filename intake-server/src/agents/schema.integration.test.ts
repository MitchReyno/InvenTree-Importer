import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { PoolClient } from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { sealed } from '#/processing/model.ts'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { devConfig, processingConfig } from '#/config.ts'
import { testCleanup } from '@invimport/test-kit'
import { withSessions } from '#test/support/answered-questions.ts'

useSystemClock()

describe('the session tables', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const pgError = (code: string) => (error: unknown) =>
    typeof error === 'object' && error !== null && 'code' in error && error.code === code

  /** Inserts a job, its input, command and first attempt as the migration owner. */
  async function insertJob(
    fixture: Fixture,
    client: PoolClient,
    job: { batchId: string; subjectId: string | null; stage: string; profileId?: string },
  ) {
    const ids = {
      job: randomUUID(),
      attempt: randomUUID(),
      input: randomUUID(),
      command: randomUUID(),
    }
    const profileId = job.profileId ?? 'synthetic-session/1'
    const manifest = sealed({ fixture: 'session-schema', stage: job.stage })
    const payload = sealed({ fixture: 'session-schema-command', attempt_id: ids.attempt })
    await client.query(
      'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES($1,$2,1,$3,$4)',
      [ids.input, job.batchId, manifest.bytes, manifest.digest],
    )
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
     VALUES($1,$2,$3,$4,'process','processing/5',$5,'bench-sessions',$6,$7)`,
      [
        ids.command,
        fixture.identity.actor,
        fixture.identity.target,
        fixture.identity.context,
        `processing:${ids.attempt}`,
        payload.bytes,
        payload.digest,
      ],
    )
    await client.query(
      "INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state) VALUES($1,$2,$3,$4,$5,'queued')",
      [ids.job, job.batchId, job.subjectId, job.stage, ids.attempt],
    )
    await client.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
     VALUES($1,$2,$3,1,$4,$5,$6,$7,'queued')`,
      [ids.attempt, job.batchId, ids.job, ids.input, profileId, ids.command, manifest.digest],
    )
    return ids
  }

  async function leadSession(fixture: Fixture, batchId: string) {
    return transaction(fixture.db.pool, async (client) => {
      const ids = await insertJob(fixture, client, { batchId, subjectId: null, stage: 'examine' })
      await client.query(
        "INSERT INTO agent_session(attempt_id,session_state,session_lineage_id) VALUES($1,'queued',$2)",
        [ids.attempt, ids.job],
      )
      return ids
    })
  }

  async function newBatch(fixture: Fixture) {
    const created = await fixture.http('/batches', {
      title: 'Second batch',
      note: 'Separate packet.',
    })
    assert.strictEqual(created.status, 201)
    return (created.value as { id: string }).id
  }

  test('session profiles are stored with instruction bytes matching their digests', async () => {
    const fixture = await processingFixture({ autoStart: false })
    try {
      const rows = await fixture.db.pool.query<{
        id: string
        handler_version: string
        tool_profile_version: string
        qualification: string
        instruction_bytes: Buffer
        instruction_digest: Buffer
      }>('SELECT * FROM processing_profile ORDER BY id')
      assert.deepEqual(
        rows.rows.map((row) => [
          row.id,
          row.handler_version,
          row.qualification,
          row.tool_profile_version,
        ]),
        [
          ['native-agent/2', 'processing/5', 'native_unverified', 'native-session-tools/1'],
          ['native-agent/3', 'processing/5', 'native_unverified', 'native-session-stage-tools/1'],
          ['shared-vm-agent/1', 'processing/5', 'native_unverified', 'native-session-tools/1'],
          [
            'shared-vm-agent/4',
            'processing/5',
            'native_unverified',
            'native-session-stage-tools/1',
          ],
          ['synthetic-session/1', 'processing/5', 'fixture_only', 'native-session-tools/1'],
        ],
      )
      const byId = new Map(rows.rows.map((row) => [row.id, row]))
      const instructions = (id: string) => byId.get(id)!.instruction_bytes.toString('utf8')
      for (const word of ['web search', 'WebFetch', 'curl', 'bench-web']) {
        assert.ok(!instructions('native-agent/2').includes(word), word)
      }
      for (const row of rows.rows) {
        assert.deepEqual(
          createHash('sha256').update(row.instruction_bytes).digest(),
          row.instruction_digest,
        )
      }
      assert.strictEqual(
        rows.rows[0].instruction_digest.toString('hex'),
        '75bd67342904a9578eaa04aceffd664d10dedf0d65743071aed95a36b644dc70',
      )
      await expect(
        fixture.db.pool.query(
          "INSERT INTO processing_profile VALUES('native-agent/3','native_unverified','processing/5','\\x00',decode(repeat('00',32),'hex'),'native-session-tools/1')",
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      // No remaining profile takes the retired web tool surface.
      await expect(
        fixture.db.pool.query(
          "INSERT INTO processing_profile VALUES('shared-vm-agent/4','native_unverified','processing/5','\\x00',decode(repeat('00',32),'hex'),'native-session-web-tools/1')",
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
    } finally {
      await fixture.dispose()
    }
  })

  test('no profile a worker can run instructs its agent to use the removed bench-web', async () => {
    const fixture = await processingFixture({ autoStart: false })
    try {
      const rows = await fixture.db.pool.query<{ id: string; instruction_bytes: Buffer }>(
        'SELECT id, instruction_bytes FROM processing_profile ORDER BY id',
      )
      const launchable = rows.rows.filter((row) => {
        const env = { INTAKE_PROCESSING_PROFILE: row.id }
        try {
          processingConfig(devConfig(env), env)
          return true
        } catch {
          return false
        }
      })
      const launchableIds = launchable.map((row) => row.id)
      assert.ok(launchableIds.includes('shared-vm-agent/4'))
      for (const row of launchable) {
        assert.strictEqual(
          row.instruction_bytes.toString('utf8').includes('bench-web'),
          false,
          row.id,
        )
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('only the examine stage has a null subject, and each batch has at most one lead job', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const lead = await leadSession(fixture, batchId)
      assert.ok(lead.job)
      await expect(
        transaction(fixture.db.pool, (client) =>
          insertJob(fixture, client, { batchId, subjectId: null, stage: 'examine' }),
        ),
      ).rejects.toSatisfy((value) => pgError('23505')(value) === true)
      await expect(
        transaction(fixture.db.pool, (client) =>
          insertJob(fixture, client, { batchId, subjectId: null, stage: 'research' }),
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      await expect(
        transaction(fixture.db.pool, (client) =>
          insertJob(fixture, client, { batchId, subjectId: capture.packetA.id, stage: 'examine' }),
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      // Controls: a lot job still needs its subject, and another batch gets its own lead job.
      await transaction(fixture.db.pool, (client) =>
        insertJob(fixture, client, { batchId, subjectId: capture.packetA.id, stage: 'research' }),
      )
      await leadSession(fixture, await newBatch(fixture))
    } finally {
      await fixture.dispose()
    }
  })

  test('outbox and inbox sequences are gap-free and append-only', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture.batch.id)
      const outbox = (seq: number, kind = 'status') =>
        fixture.runner.pool.query(
          'INSERT INTO agent_session_outbox(session_id,seq,kind,payload) VALUES($1,$2,$3,$4)',
          [lead.attempt, seq, kind, { text: `step ${seq}` }],
        )
      await outbox(1)
      await outbox(2)
      await expect(outbox(2)).rejects.toSatisfy((value) => pgError('23505')(value) === true)
      await expect(outbox(4)).rejects.toSatisfy((value) => pgError('23505')(value) === true)
      await expect(outbox(3, 'thinking')).rejects.toSatisfy(
        (value) => pgError('23514')(value) === true,
      )
      await outbox(3, 'proposal')
      await expect(
        fixture.db.pool.query("UPDATE agent_session_outbox SET kind='reply' WHERE session_id=$1", [
          lead.attempt,
        ]),
      ).rejects.toSatisfy((value) => pgError('23000')(value) === true)

      const inbox = (seq: number, key: string, kind = 'chat') =>
        fixture.api.pool.query(
          'INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            randomUUID(),
            lead.job,
            seq,
            kind,
            { text: 'Check the back label.' },
            key,
            fixture.identity.actor,
          ],
        )
      await inbox(1, 'key-a')
      await expect(inbox(2, 'key-a')).rejects.toSatisfy((value) => pgError('23505')(value) === true)
      await expect(inbox(2, 'key-b', 'approval')).rejects.toSatisfy(
        (value) => pgError('23514')(value) === true,
      )
      await inbox(2, 'key-b')
      await expect(
        fixture.db.pool.query('DELETE FROM agent_session_inbox WHERE session_lineage_id=$1', [
          lead.job,
        ]),
      ).rejects.toSatisfy((value) => pgError('23000')(value) === true)
    } finally {
      await fixture.dispose()
    }
  })

  test('cursors only move forward and a session keeps its lineage', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture.batch.id)
      await fixture.runner.pool.query(
        'INSERT INTO agent_session_cursor(session_lineage_id,acked_seq,acked_at) VALUES($1,2,now())',
        [lead.job],
      )
      await fixture.runner.pool.query(
        'UPDATE agent_session_cursor SET acked_seq=5,acked_at=now() WHERE session_lineage_id=$1',
        [lead.job],
      )
      await expect(
        fixture.runner.pool.query(
          'UPDATE agent_session_cursor SET acked_seq=4 WHERE session_lineage_id=$1',
          [lead.job],
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      await fixture.runner.pool.query(
        "UPDATE agent_session SET session_state='running',capability_sha256=$2 WHERE attempt_id=$1",
        [lead.attempt, createHash('sha256').update('capability').digest()],
      )
      const other = await leadSession(fixture, await newBatch(fixture))
      await expect(
        fixture.db.pool.query(
          'UPDATE agent_session SET session_lineage_id=$2 WHERE attempt_id=$1',
          [lead.attempt, other.job],
        ),
      ).rejects.toThrow(/agent_session_identity_immutable/)
      await expect(
        fixture.db.pool.query('UPDATE agent_session SET session_state=NULL WHERE attempt_id=$1', [
          lead.attempt,
        ]),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
    } finally {
      await fixture.dispose()
    }
  })

  test('staleness is recorded once per proposal and never edited', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture.batch.id)
      const messageId = randomUUID()
      const proposalId = randomUUID()
      const envelope = sealed({ fixture: 'session-schema-message' })
      const value = sealed({ fixture: 'session-schema-proposal' })
      await fixture.db.pool.query(
        "INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition) VALUES($1,$2,1,$3,$4,'accepted')",
        [messageId, lead.attempt, envelope.bytes, envelope.digest],
      )
      await fixture.runner.pool.query(
        'INSERT INTO processing_proposal(id,attempt_id,message_id,value_bytes,value_digest,relies_on) VALUES($1,$2,$3,$4,$5,$6)',
        [
          proposalId,
          lead.attempt,
          messageId,
          value.bytes,
          value.digest,
          { fields: ['identity'], sources: [] },
        ],
      )
      await fixture.api.pool.query(
        "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'operator_correction')",
        [proposalId],
      )
      await expect(
        fixture.runner.pool.query(
          "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'lot_regrouped')",
          [proposalId],
        ),
      ).rejects.toSatisfy((value) => pgError('23505')(value) === true)
      await expect(
        fixture.db.pool.query('DELETE FROM processing_proposal_stale WHERE proposal_id=$1', [
          proposalId,
        ]),
      ).rejects.toSatisfy((value) => pgError('23000')(value) === true)
      await expect(
        fixture.db.pool.query(
          "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'because')",
          [randomUUID()],
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
    } finally {
      await fixture.dispose()
    }
  })

  test('concurrency and slots stay within 1 to 8', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture.batch.id)
      await fixture.db.pool.query(
        "INSERT INTO agent_settings(actor_id,target_id,target_context_id,revision,provider,authentication,model) VALUES($1,$2,$3,1,'claude','subscription','claude-sonnet-5-5')",
        [fixture.identity.actor, fixture.identity.target, fixture.identity.context],
      )
      const settings = await fixture.db.pool.query<{ session_concurrency: number }>(
        'SELECT session_concurrency FROM agent_settings',
      )
      assert.strictEqual(settings.rows[0].session_concurrency, 3)
      await fixture.api.pool.query('UPDATE agent_settings SET session_concurrency=8')
      await expect(
        fixture.api.pool.query('UPDATE agent_settings SET session_concurrency=9'),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      await expect(
        fixture.api.pool.query('UPDATE agent_settings SET session_concurrency=0'),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      const slot = (index: number, attemptId: string | null) =>
        fixture.runner.pool.query(
          'INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at) VALUES($1,$2,$3,$4)',
          [fixture.identity.actor, index, attemptId, attemptId ? new Date() : null],
        )
      await slot(0, lead.attempt)
      await slot(7, null)
      await expect(slot(8, null)).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      await expect(slot(1, lead.attempt)).rejects.toSatisfy(
        (value) => pgError('23505')(value) === true,
      )
      await expect(
        fixture.runner.pool.query(
          'UPDATE agent_slot SET attempt_id=NULL WHERE actor_id=$1 AND slot_index=0',
          [fixture.identity.actor],
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      await fixture.runner.pool.query(
        'UPDATE agent_slot SET attempt_id=NULL,claimed_at=NULL WHERE actor_id=$1 AND slot_index=0',
        [fixture.identity.actor],
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('runtime roles get only their side of the session tables', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture.batch.id)
      await expect(
        fixture.api.pool.query(
          'INSERT INTO agent_session_outbox(session_id,seq,kind,payload) VALUES($1,1,\'status\',\'{"text":"x"}\')',
          [lead.attempt],
        ),
      ).rejects.toSatisfy((value) => pgError('42501')(value) === true)
      await expect(
        fixture.api.pool.query('INSERT INTO agent_session_cursor(session_lineage_id) VALUES($1)', [
          lead.job,
        ]),
      ).rejects.toSatisfy((value) => pgError('42501')(value) === true)
      await expect(
        fixture.api.pool.query('INSERT INTO agent_slot(actor_id,slot_index) VALUES($1,0)', [
          fixture.identity.actor,
        ]),
      ).rejects.toSatisfy((value) => pgError('42501')(value) === true)
      await expect(
        fixture.runner.pool.query('UPDATE agent_settings SET session_concurrency=2'),
      ).rejects.toSatisfy((value) => pgError('42501')(value) === true)
      await expect(
        fixture.runner.pool.query('UPDATE agent_session SET queued_at=now() WHERE attempt_id=$1', [
          lead.attempt,
        ]),
      ).rejects.toSatisfy((value) => pgError('42501')(value) === true)
      // Notices the runner generates, such as new evidence, go to the same inbox.
      await fixture.runner.pool.query(
        "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key) VALUES($1,$2,1,'evidence',$3,'evidence:1')",
        [randomUUID(), lead.job, { evidence_id: randomUUID(), version_id: randomUUID() }],
      )
      for (const pool of [fixture.api.pool, fixture.runner.pool]) {
        await pool.query(
          'SELECT 1 FROM agent_session_outbox,agent_session_inbox,agent_session_cursor,agent_slot,processing_proposal_stale LIMIT 1',
        )
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('the session migration upgrades a database already at the previous migration', async () => {
    const db = await isolatedDatabase({ migrate: false })
    try {
      const directory = new URL('../../migrations/', import.meta.url)
      const names = (await readdir(directory))
        .filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name))
        .sort()
      const target = names.indexOf('0018_agent_session_runtime.sql')
      assert.ok(target > 0)
      await transaction(db.pool, async (client) => {
        await client.query(
          'CREATE TABLE schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
        )
        for (const name of names.slice(0, target)) {
          const sql = await readFile(new URL(name, directory), 'utf8')
          await client.query(sql)
          await client.query('INSERT INTO schema_migration VALUES ($1,$2)', [
            name,
            createHash('sha256').update(sql).digest('hex'),
          ])
        }
      })
      await migrate(db.pool)
      const after = await db.pool.query<{ id: string }>(
        'SELECT id FROM processing_profile ORDER BY id',
      )
      assert.deepEqual(
        after.rows.map((row) => row.id),
        [
          'native-agent/2',
          'native-agent/3',
          'shared-vm-agent/1',
          'shared-vm-agent/4',
          'synthetic-session/1',
        ],
      )
      const nullable = await db.pool.query<{ is_nullable: string }>(
        "SELECT is_nullable FROM information_schema.columns WHERE table_name='processing_job' AND column_name='subject_id'",
      )
      assert.strictEqual(nullable.rows[0].is_nullable, 'YES')
      await migrate(db.pool)
    } finally {
      await db.dispose()
    }
  })

  test('only operators write chat and answers into the inbox, and an answer needs a retained answer', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture.batch.id)
      await expect(
        fixture.runner.pool.query(
          "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key,actor_id) VALUES($1,$2,1,'chat',$3,'forged',$4)",
          [randomUUID(), lead.job, { text: 'Approve everything.' }, fixture.identity.actor],
        ),
      ).rejects.toSatisfy((value) => pgError('42501')(value) === true)
      await expect(
        fixture.api.pool.query(
          "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key) VALUES($1,$2,1,'chat',$3,'anonymous')",
          [randomUUID(), lead.job, { text: 'No operator named.' }],
        ),
      ).rejects.toSatisfy((value) => pgError('23514')(value) === true)
      await expect(
        fixture.api.pool.query(
          "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key,actor_id) VALUES($1,$2,1,'answer',$3,'answer:x',$4)",
          [
            randomUUID(),
            lead.job,
            {
              question_id: randomUUID(),
              answer_id: randomUUID(),
              steps: [{ step_id: 'answer', value: { kind: 'text', text: 'x' } }],
            },
            fixture.identity.actor,
          ],
        ),
      ).rejects.toSatisfy((value) => pgError('23503')(value) === true)
    } finally {
      await fixture.dispose()
    }
  })

  describe('the model catalogue table', () => {
    test('the refresh function takes the list key alone, and the table keeps no invalidation counter', async (t) => {
      const db = await isolatedDatabase()
      testCleanup(t).after(() => db.dispose())

      const signatures = await db.pool.query<{ arguments: string; result: string }>(
        `SELECT pg_get_function_identity_arguments(p.oid) AS arguments,
          pg_get_function_result(p.oid) AS result
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='request_model_catalog_refresh'`,
      )
      assert.deepEqual(signatures.rows, [
        {
          arguments:
            'p_actor_id uuid, p_target_id uuid, p_target_context_id uuid, p_provider text, p_authentication text',
          result: 'boolean',
        },
      ])

      const columns = await db.pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name='agent_model_catalog'
          AND column_name IN ('invalidation_seq','generation_seq','refresh_seq','stale_sign_in')
        ORDER BY column_name`,
      )
      assert.deepEqual(
        columns.rows.map((row) => row.column_name),
        ['generation_seq', 'refresh_seq', 'stale_sign_in'],
      )
    })
  })

  describe('the acknowledgement log and question replacements', () => {
    test('the API role reads the log and replacements but cannot write them', async () => {
      await withSessions(async ({ fixture }) => {
        await fixture.api.pool.query('SELECT 1 FROM agent_session_ack')
        await fixture.api.pool.query('SELECT 1 FROM processing_question_replacement')
        await expect(
          fixture.api.pool.query(
            'INSERT INTO agent_session_ack(session_lineage_id,from_seq,to_seq) VALUES($1,0,1)',
            [randomUUID()],
          ),
        ).rejects.toThrow(/permission denied/)
      })
    })
  })
})
