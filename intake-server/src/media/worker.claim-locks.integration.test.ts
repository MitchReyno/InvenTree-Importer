import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { manualFixture } from '#test/support/manual.ts'
import { backendPid, release } from '#test/support/pg-locks.ts'
import { withPrivateDispatcher } from '#test/support/stand-in-dispatcher.ts'
import { DECODER_BUILD } from './media.service.ts'
import { processMediaCommand } from './worker.service.ts'

useSystemClock()

describe('worker', () => {
  // A private dispatcher, so the claim reaches its lock barrier however busy the host's decoder is.
  test('media claim skips a locked command and locks only its chosen command, not joined authority rows', () =>
    withPrivateDispatcher(async () => {
      const fixture = await manualFixture({ media: true })
      const blocker = await fixture.db.pool.connect()
      const probe = await fixture.db.pool.connect()
      let processing: Promise<boolean> | undefined
      try {
        const capture = await fixture.seedCapture()
        const store = fixture.store
        assert.ok(store)
        const evidenceId = randomUUID()
        const versions = [randomUUID(), randomUUID()]
        const commands = [
          '00000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000002',
        ]
        const digest = Buffer.alloc(32, 7)
        await fixture.db.pool.query('INSERT INTO media_blob(digest,byte_size) VALUES($1,1)', [
          digest,
        ])
        await fixture.db.pool.query(
          "INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,'Claim fixture',$3)",
          [evidenceId, capture.batch.id, fixture.config.actorId],
        )
        for (let index = 0; index < 2; index++) {
          await fixture.db.pool.query(
            "INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id) VALUES($1,$2,$3,'original',$4,'image/png',$5)",
            [versions[index], capture.batch.id, evidenceId, digest, fixture.config.actorId],
          )
          await fixture.db.pool.query(
            "INSERT INTO media_decode_command(id,batch_id,version_id,build,created_at) VALUES($1,$2,$3,$4,'2026-01-01T00:00:00Z')",
            [commands[index], capture.batch.id, versions[index], DECODER_BUILD],
          )
        }
        await blocker.query('BEGIN')
        await blocker.query('SELECT id FROM media_decode_command WHERE id=$1 FOR UPDATE', [
          commands[0],
        ])
        await blocker.query('SAVEPOINT second_command')
        await blocker.query('SELECT id FROM media_decode_command WHERE id=$1 FOR UPDATE', [
          commands[1],
        ])
        assert.equal(
          await processMediaCommand(
            fixture.db.pool,
            store,
            fixture.config,
            `sha256:${'0'.repeat(64)}`,
            { log: discardLog(systemClock) },
          ),
          false,
        )
        await blocker.query('ROLLBACK TO SAVEPOINT second_command')
        await blocker.query('LOCK TABLE media_decode_claim IN SHARE MODE')
        const holderPid = await backendPid(blocker)
        processing = processMediaCommand(
          fixture.db.pool,
          store,
          fixture.config,
          `sha256:${'0'.repeat(64)}`,
          { log: discardLog(systemClock) },
        )
        void processing.catch(() => undefined)
        const deadline = Date.now() + 3000
        let waiterPid: number | undefined
        while (Date.now() < deadline) {
          const waiting = await fixture.db.pool.query<{ pid: number }>(
            'SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1::integer=ANY(pg_blocking_pids(pid))',
            [holderPid],
          )
          if (waiting.rows.length) {
            waiterPid = waiting.rows[0].pid
            break
          }
          await setTimeout(10)
        }
        assert.ok(waiterPid, 'The selected claim insert must reach the deliberate table barrier')
        await probe.query('BEGIN')
        await probe.query('SELECT id FROM capture_batch WHERE id=$1 FOR UPDATE NOWAIT', [
          capture.batch.id,
        ])
        await probe.query('SELECT id FROM media_version WHERE id=$1 FOR UPDATE NOWAIT', [
          versions[1],
        ])
        await assert.rejects(
          () =>
            probe.query('SELECT id FROM media_decode_command WHERE id=$1 FOR UPDATE NOWAIT', [
              commands[1],
            ]),
          { code: '55P03' },
        )
        await probe.query('ROLLBACK')
        await blocker.query('ROLLBACK')
        assert.equal(await processing, true)
        const claims = await fixture.db.pool.query('SELECT command_id FROM media_decode_claim')
        assert.deepEqual(claims.rows, [{ command_id: commands[1] }])
        const results = await fixture.db.pool.query(
          'SELECT state FROM media_decode_result WHERE command_id=$1',
          [commands[1]],
        )
        assert.equal(results.rows[0].state, 'interrupted')
      } finally {
        await release(blocker)
        await release(probe)
        await processing?.catch(() => undefined)
        await fixture.dispose()
      }
    }))
})
