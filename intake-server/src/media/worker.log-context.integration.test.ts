import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog, log } from '#/events/log.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { captureLogs } from '#test/support/logs.ts'
import { manualFixture } from '#test/support/manual.ts'
import { withPrivateDispatcher } from '#test/support/stand-in-dispatcher.ts'
import { DECODER_BUILD } from './media.service.ts'
import { processMediaCommand } from './worker.service.ts'

useSystemClock()

describe('worker log context', () => {
  test('a claimed command’s records carry its batch, and a pass that finds none carries nothing', (t) =>
    withPrivateDispatcher(async () => {
      const fixture = await manualFixture({ media: true })
      try {
        const capture = await fixture.seedCapture()
        const store = fixture.store
        assert.ok(store)
        const evidenceId = randomUUID()
        const versionId = randomUUID()
        const commandId = '00000000-0000-4000-8000-000000000001'
        // The blob's row exists and its bytes do not, so reading it interrupts the decode.
        const digest = Buffer.alloc(32, 7)
        await fixture.db.pool.query('INSERT INTO media_blob(digest,byte_size) VALUES($1,1)', [
          digest,
        ])
        await fixture.db.pool.query(
          "INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,'Context fixture',$3)",
          [evidenceId, capture.batch.id, fixture.config.actorId],
        )
        await fixture.db.pool.query(
          "INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id) VALUES($1,$2,$3,'original',$4,'image/png',$5)",
          [versionId, capture.batch.id, evidenceId, digest, fixture.config.actorId],
        )
        await fixture.db.pool.query(
          "INSERT INTO media_decode_command(id,batch_id,version_id,build,created_at) VALUES($1,$2,$3,$4,'2026-01-01T00:00:00Z')",
          [commandId, capture.batch.id, versionId, DECODER_BUILD],
        )
        const image = `sha256:${'0'.repeat(64)}`
        const captured = captureLogs(t)

        const pass = () =>
          processMediaCommand(fixture.db.pool, store, fixture.config, image, {
            log: discardLog(),
          })

        assert.equal(await pass(), true)
        assert.equal(await pass(), false)
        log.info({ event: 'media_pass_idle' })

        assert.deepEqual(
          captured.records.map((record) => [record.event, record.command_id, record.batch_id]),
          [
            ['media_decode_interrupted', commandId, capture.batch.id],
            ['media_pass_idle', undefined, undefined],
          ],
        )
        assert.equal(captured.records[0]!.level, 'warn')
      } finally {
        await fixture.dispose()
      }
    }))
})
