import { useSystemClock } from '#test/support/clocks.ts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { executorFixture } from '#test/support/executor.ts'
import { commitAckProxy } from '#test/fixtures/commit-ack-proxy.ts'
import { database, transaction } from '#/db/database.ts'
import {
  cancelRun,
  snapshot,
  loadRun,
  retainOriginalSource,
} from '#/execution/authority.service.ts'
import { executeRun } from '#/execution/apply.service.ts'
import { grantExecutor } from '#/execution/grants.ts'
import { WriterConnection } from '#/execution/ownership.service.ts'

useSystemClock()

async function executor(t: TestHooks) {
  const f = await executorFixture()
  testCleanup(t).after(() => f.dispose())
  const cancel = (runId: string) =>
    transaction(f.db.pool, (client) => cancelRun(client, runId, f.authority.actor))
  /** A run of two lines, and the second one's key. */
  const twoLines = async () => {
    const { plan } = f.planned([...f.plan.operations, f.line()])
    const run = await f.reserve(f.reservation(plan))
    return { ...run, second: plan.operations[1]!.operationKey }
  }
  return { ...f, cancel, twoLines }
}

describe('executor', () => {
  test('approving again adopts the first run, and what it retained can’t be changed', async (t) => {
    const f = await executor(t)
    const input = f.reservation()
    const run = await f.reserve(input)
    const again = { approvalId: randomUUID(), runId: randomUUID(), commandId: randomUUID() }

    assert.strictEqual((await f.reserve({ ...input, ...again })).runId, run.runId)
    const [line] = f.plan.operations
    const { bytes, digest } = f.planned([{ ...line!, quantity: '2' }])
    await expect(f.reserve({ ...input, bytes, digest })).rejects.toThrow(
      /approval_payload_conflict/,
    )

    const retained = ['executor_approval', 'executor_run', 'executor_operation']
    for (const table of [...retained, 'command']) {
      const { rows } = await f.db.pool.query(`SELECT count(*) FROM ${table}`)
      assert.strictEqual(rows[0].count, '1', table)
    }
    const immutable = [
      ...[...retained, 'executor_source', 'executor_deployment'].map(
        (name) => `DELETE FROM ${name}`,
      ),
      'UPDATE executor_operation SET contribution_key=gen_random_uuid()',
      'UPDATE executor_guard SET original_key=original_key',
    ]
    for (const sql of immutable) {
      await expect(f.db.pool.query(sql), sql).rejects.toThrow(/immutable_authority/)
    }

    await transaction(f.db.pool, (client) => retainOriginalSource(client, f.plan))
    await expect(
      transaction(f.db.pool, (client) =>
        retainOriginalSource(client, { ...f.plan, originalSourceKey: randomUUID() }),
      ),
    ).rejects.toThrow(/original_source_binding_conflict/)
    assert.lengthOf(await f.fake.records(), 0)
  })

  test('a cancellation before a create is authorised stops it until its line is resumed', async (t) => {
    const f = await executor(t)
    const run = await f.reserve()

    const result = await f.apply(run.runId, async (phase, kind) => {
      if (phase === 'before_authorize' && kind === 'create') {
        await f.cancel(run.runId)
      }
    })

    assert.strictEqual(result.state, 'settled_incomplete')
    assert.lengthOf(await f.creates(), 0)
    await expect(f.reserve(f.reservation())).rejects.toThrow(
      /original_contribution_already_approved/,
    )
    const recovery = await f.recover(run.runId)
    const resumed = await f.apply(run.runId, undefined, [recovery])
    assert.deepEqual(resumed.confirmedStockIds, ['7101'])
    assert.lengthOf(await f.creates(), 1)
  })

  test('an unknown create stops the other lines, even one selected before it', async (t) => {
    const f = await executor(t)
    const { runId, second } = await f.twoLines()
    const selected = await f.recover(runId, second)
    await f.fake.fault('drop_response')

    assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
    await f.fake.fault('none')

    await expect(f.recover(runId, second)).rejects.toThrow(/effect_create_not_recoverable/)
    assert.strictEqual((await f.apply(runId, undefined, [selected])).state, 'recovery_required')
    assert.lengthOf(await f.creates(), 1)
  })

  test('a create that may have left is unknown, and one stopped before it left may be resumed', async (t) => {
    const crashed = await executor(t)
    const lost = await crashed.reserve()
    const crash = crashed.apply(lost.runId, async (phase, kind) => {
      if (phase === 'intent_committed' && kind === 'create') {
        throw new Error('lost_commit_ack_fixture')
      }
    })
    await expect(crash).rejects.toThrow(/lost_commit_ack_fixture/)
    const [unknown] = (await snapshot(crashed.db.pool, lost.runId)).operations
    assert.strictEqual(unknown!.certainty, 'unknown')
    await expect(crashed.recover(lost.runId)).rejects.toThrow(/effect_create_not_recoverable/)

    const f = await executor(t)
    const run = await f.reserve()
    let stopped = false
    await f.apply(
      run.runId,
      async (phase, kind) => {
        stopped ||= phase === 'intent_committed' && kind === 'create'
      },
      [],
      () => stopped,
    )
    const [unsent] = (await snapshot(f.db.pool, run.runId)).operations
    assert.strictEqual(unsent!.certainty, 'none')
    assert.lengthOf(await f.creates(), 0)
    const resumed = await f.apply(run.runId, undefined, [await f.recover(run.runId)])
    assert.deepEqual(resumed.confirmedStockIds, ['7101'])
  })

  test('a create whose commit is never acknowledged isn’t sent, and is unknown', async (t) => {
    const f = await executor(t)
    const { runId } = await f.reserve()
    const proxy = await commitAckProxy(f.db.url)
    const proxied = database(proxy.url)
    const writer = new WriterConnection(f.db.url)
    const claim = await f.gate.claim()
    try {
      await writer.acquire(f.plan.deploymentId)

      const lost = executeRun(
        {
          pool: proxied.pool,
          writer,
          gate: f.gate,
          claimToken: claim.token,
          profile: f.profile,
          stopped: () => false,
          checkpoint: async (phase, kind) => {
            if (phase === 'before_authorize' && kind === 'create') {
              proxy.dropNextCommit()
            }
          },
        },
        runId,
      )

      await expect(lost).rejects.toThrow(/Connection terminated/)
      assert.strictEqual(proxy.losses, 1)
      const { rows } = await f.db.pool.query(
        "SELECT count(*) FROM executor_supported_intent WHERE kind='create'",
      )
      assert.strictEqual(rows[0].count, '1', 'the intent was committed')
      assert.lengthOf(await f.creates(), 0)
      assert.strictEqual((await snapshot(f.db.pool, runId)).state, 'recovery_required')
      await expect(f.recover(runId)).rejects.toThrow(/effect_create_not_recoverable/)
    } finally {
      await writer.close()
      await claim.releaseAfterReap()
      await proxied.close()
      await proxy.close()
    }
  })

  test('nothing is asked under another activation, or from a damaged plan', async (t) => {
    const f = await executor(t)
    const run = await f.reserve()
    const path = join(f.root, 'activation.json')
    const original = await readFile(path, 'utf8')
    for (const changes of [
      { enabled: false },
      { epoch: randomUUID() },
      { origin: 'http://127.0.0.1:1' },
      { build: 'changed' },
    ]) {
      await writeFile(path, JSON.stringify({ ...JSON.parse(original), ...changes }))
      await expect(f.apply(run.runId)).rejects.toThrow(/apply_disabled|external_epoch_mismatch/)
    }
    await unlink(path)
    await expect(f.apply(run.runId)).rejects.toThrow(/ENOENT/)
    await writeFile(path, original, { mode: 0o600 })

    // Damage only a database administrator could do.
    await f.db.pool.query(
      'ALTER TABLE executor_approval DISABLE TRIGGER executor_approval_immutable',
    )
    await f.db.pool.query('UPDATE executor_approval SET plan_bytes=$1', [Buffer.from('{}')])
    await expect(f.apply(run.runId)).rejects.toThrow(/retained_bytes_corrupt/)
    assert.lengthOf(await f.fake.records(), 0)
  })

  test('a cancellation lets a create already authorised finish, and revokes earlier selections', async (t) => {
    const f = await executor(t)
    const { runId, second } = await f.twoLines()

    const result = await f.apply(runId, async (phase, kind) => {
      if (phase === 'intent_committed' && kind === 'create') {
        await f.cancel(runId)
      }
    })
    assert.strictEqual(result.state, 'settled_incomplete')
    assert.deepEqual(result.confirmedStockIds, ['7101'])

    const recovery = await f.recover(runId, second)
    await f.cancel(runId)
    assert.strictEqual((await f.apply(runId, undefined, [recovery])).state, 'settled_incomplete')
    assert.lengthOf(await f.creates(), 1)
  })

  test('the apply role reads and locks a run, but can’t approve one or change its history', async (t) => {
    const f = await executor(t)
    const role = `intake_apply_${randomUUID().replaceAll('-', '')}`
    const run = await f.reserve()
    await f.db.pool.query(`CREATE ROLE ${role} NOLOGIN`)
    const client = await f.db.pool.connect()
    try {
      await grantExecutor(f.db.pool, role, 'apply')
      await client.query(`SET ROLE ${role}`)
      assert.strictEqual((await loadRun(client, run.runId)).runId, run.runId)
      for (const [sql, refusal] of [
        ['TRUNCATE executor_supported_intent', /permission denied/],
        ['DELETE FROM executor_operation', /permission denied/],
        ['INSERT INTO executor_approval SELECT * FROM executor_approval', /permission denied/],
        ['INSERT INTO executor_source SELECT * FROM executor_source', /permission denied/],
        ['ALTER TABLE executor_supported_effect DISABLE TRIGGER ALL', /must be owner/],
        ['DELETE FROM executor_supported_intent', /permission denied/],
        [
          'INSERT INTO executor_supported_operation SELECT * FROM executor_supported_operation',
          /permission denied/,
        ],
        ['UPDATE executor_supported_effect SET certainty=certainty', /permission denied/],
        ['UPDATE executor_run SET id=id', /immutable_authority/],
        ['UPDATE target SET profile=profile', /permission denied/],
      ] as const) {
        await expect(client.query(sql), sql).rejects.toThrow(refusal)
      }
      await client.query('BEGIN')
      await client.query('SELECT id FROM target FOR UPDATE')
      await client.query('SELECT id FROM executor_run FOR UPDATE')
      await client.query('ROLLBACK')
    } finally {
      await client.query('RESET ROLE')
      client.release()
      await f.db.pool.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`)
    }
  })

  test('a database restored from before a write can’t send it again under new IDs', async (t) => {
    const f = await executor(t)
    // InvenTree’s own tables and the deployment's files stay outside what is restored.
    const tables = [
      'executor_guard',
      'executor_approval',
      'command',
      'executor_run',
      'executor_operation',
      'executor_cancel',
      'executor_supported_operation',
      'executor_supported_recovery',
      'executor_supported_intent',
      'executor_supported_result',
      'executor_supported_effect',
      'executor_supported_assessment',
    ]
    await f.db.pool.query('CREATE SCHEMA owned_backup')
    for (const table of tables) {
      await f.db.pool.query(`CREATE TABLE owned_backup.${table} AS TABLE ${table}`)
    }
    const run = await f.reserve()
    assert.deepEqual((await f.apply(run.runId)).confirmedStockIds, ['7101'])

    await transaction(f.db.pool, async (client) => {
      await client.query(`TRUNCATE ${tables.join(',')} CASCADE`)
      for (const table of tables) {
        await client.query(
          `INSERT INTO ${table} OVERRIDING SYSTEM VALUE SELECT * FROM owned_backup.${table}`,
        )
      }
    })
    const alias = randomUUID()
    await f.db.pool.query('INSERT INTO executor_source VALUES ($1,$2,$3)', [
      f.plan.targetId,
      alias,
      f.plan.originalSourceKey,
    ])
    const { plan } = f.planned(f.plan.operations, { sourceId: alias })
    const replacement = await f.reserve(f.reservation(plan))

    await expect(f.apply(replacement.runId)).rejects.toThrow(/restore_history_missing/)
    assert.lengthOf(await f.creates(), 1)
  })
})
