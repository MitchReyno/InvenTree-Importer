import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { sealed } from '#/processing/model.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'

useSystemClock()

describe('dead-state-migration', () => {
  const MIGRATION = '0088_drop_dead_state.sql'
  const RETIRED = [
    'native-agent/1',
    'restricted-research-stub/1',
    'shared-vm-agent/2',
    'shared-vm-agent/3',
    'synthetic-research/1',
    'synthetic-research/2',
  ]
  const KEPT = [
    'native-agent/2',
    'native-agent/3',
    'shared-vm-agent/1',
    'shared-vm-agent/4',
    'synthetic-session/1',
  ]

  /** A database as deployed before the migration, with an actor and a drain fence. */
  async function earlierDatabase(t: TestContext) {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    const identity = await seedAuthority(db.pool)
    await db.pool.query("INSERT INTO agent_vm_drain_fence(actor_id,set_by) VALUES($1,'api')", [
      identity.actor,
    ])
    await db.pool.query('INSERT INTO processing_lane(actor_id) VALUES($1)', [identity.actor])
    return { pool: db.pool, identity }
  }

  /** One queued lot job, as rows: this build's code no longer writes the retired values. */
  async function seedJob(
    { pool, identity }: Awaited<ReturnType<typeof earlierDatabase>>,
    job: { stage: string; profileId: string },
  ) {
    const id = {
      source: randomUUID(),
      stream: randomUUID(),
      batch: randomUUID(),
      lot: randomUUID(),
      job: randomUUID(),
      attempt: randomUUID(),
      input: randomUUID(),
      command: randomUUID(),
    }
    const bytes = sealed({ fixture: 'dead-state-migration' })
    await transaction(pool, async (client) => {
      await client.query(
        'INSERT INTO capture_source(id,namespace_key,created_by) VALUES($1,$2,$3)',
        [id.source, `native_batch:${id.source}`, identity.actor],
      )
      await client.query('INSERT INTO ui_stream(id,stream_key) VALUES($1,$2)', [
        id.stream,
        `capture:${id.batch}`,
      ])
      await client.query(
        `INSERT INTO capture_batch(id,source_id,stream_id,actor_id,target_id,target_context_id,title,revision)
         VALUES($1,$2,$3,$4,$5,$6,'Earlier batch',1)`,
        [id.batch, id.source, id.stream, identity.actor, identity.target, identity.context],
      )
      await client.query(
        "INSERT INTO capture_subject(id,batch_id,kind,label) VALUES($1,$2,'lot','Earlier lot')",
        [id.lot, id.batch],
      )
      await client.query(
        'INSERT INTO capture_lot(id,batch_id,source_id,contribution_key) VALUES($1,$2,$3,$4)',
        [id.lot, id.batch, id.source, randomUUID()],
      )
      await client.query(
        'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES($1,$2,1,$3,$4)',
        [id.input, id.batch, bytes.bytes, bytes.digest],
      )
      await client.query(
        `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
         VALUES($1,$2,$3,$4,'process','processing/5',$5,'bench-sessions',$6,$7)`,
        [
          id.command,
          identity.actor,
          identity.target,
          identity.context,
          `processing:${id.attempt}`,
          bytes.bytes,
          bytes.digest,
        ],
      )
      await client.query(
        "INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state) VALUES($1,$2,$3,$4,$5,'queued')",
        [id.job, id.batch, id.lot, job.stage, id.attempt],
      )
      await client.query(
        `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
         VALUES($1,$2,$3,1,$4,$5,$6,$7,'queued')`,
        [id.attempt, id.batch, id.job, id.input, job.profileId, id.command, bytes.digest],
      )
    })
  }

  async function profiles(pool: Pool) {
    const rows = await pool.query<{ id: string }>('SELECT id FROM processing_profile')
    return rows.rows.map((row) => row.id).sort()
  }

  async function applied(pool: Pool) {
    const rows = await pool.query('SELECT 1 FROM schema_migration WHERE name=$1', [MIGRATION])
    return rows.rowCount === 1
  }

  test('the dead tables, function, lane column and retired profiles go; current rows stay', async (t) => {
    const earlier = await earlierDatabase(t)
    const { pool, identity } = earlier
    assert.deepEqual(await profiles(pool), [...RETIRED, ...KEPT].sort())
    await seedJob(earlier, { stage: 'research', profileId: 'synthetic-session/1' })
    const packs = 'SELECT count(*)::int AS n FROM processing_stage_instructions'
    const packsBefore = await pool.query(packs)

    await migrate(pool)

    const gone = await pool.query<{ name: string; relation: string | null }>(
      `SELECT name, to_regclass('public.'||name)::text AS relation FROM unnest($1::text[]) AS name`,
      [
        [
          'processing_dependency',
          'research_receipt',
          'agent_vm_drain_fence',
          'agent_session_parked',
          'agent_session_drain_turn',
        ],
      ],
    )
    assert.deepEqual(
      gone.rows.filter((row) => row.relation !== null),
      [],
    )
    const order = await pool.query(
      "SELECT to_regproc('public.require_processing_dependency_order') AS name",
    )
    assert.isNull(order.rows[0].name)
    const lane = await pool.query('SELECT * FROM processing_lane')
    assert.deepEqual(lane.rows, [{ actor_id: identity.actor }])
    assert.deepEqual(await profiles(pool), KEPT)
    assert.deepEqual((await pool.query(packs)).rows, packsBefore.rows)
    assert.strictEqual((await pool.query('SELECT 1 FROM processing_attempt')).rowCount, 1)
  })

  test('the narrowed checks refuse a removed stage and a retired profile, and profiles stay immutable', async (t) => {
    const db = await isolatedDatabase()
    testCleanup(t).after(() => db.dispose())
    const identity = await seedAuthority(db.pool)
    const seeded = { pool: db.pool, identity }
    for (const stage of ['reading', 'identifying']) {
      await expect(
        seedJob(seeded, { stage, profileId: 'synthetic-session/1' }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'processing_job_stage_check' })
    }
    await seedJob(seeded, { stage: 'images', profileId: 'synthetic-session/1' })
    await expect(
      db.pool.query(
        "INSERT INTO processing_profile VALUES('shared-vm-agent/3','native_unverified','processing/5','\\x00',decode(repeat('00',32),'hex'),'native-session-web-tools/1')",
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'processing_profile_version_pair_check',
    })
    await expect(
      db.pool.query("DELETE FROM processing_profile WHERE id='shared-vm-agent/4'"),
    ).rejects.toMatchObject({ code: '23000', message: 'immutable_authority' })
  })

  for (const [label, job, refusal] of [
    [
      'an attempt bound to a retired profile',
      { stage: 'research', profileId: 'shared-vm-agent/3' },
      { code: '23503' },
    ],
    [
      'a job at a removed stage',
      { stage: 'reading', profileId: 'synthetic-session/1' },
      { code: '23514', constraint: 'processing_job_stage_check' },
    ],
  ] as const) {
    test(`${label} refuses the whole migration and loses nothing`, async (t) => {
      const earlier = await earlierDatabase(t)
      await seedJob(earlier, job)

      await expect(migrate(earlier.pool)).rejects.toMatchObject(refusal)

      assert.isFalse(await applied(earlier.pool))
      assert.deepEqual(await profiles(earlier.pool), [...RETIRED, ...KEPT].sort())
      const fence = await earlier.pool.query('SELECT 1 FROM agent_vm_drain_fence')
      assert.strictEqual(fence.rowCount, 1)
    })
  }
})
