import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { grantMedia } from '#/media/grants.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { runSessionTurn, syntheticSessionDriver } from '#/agents/session/session-runner.service.ts'
import { recordingScheduler } from '#test/support/continuation.ts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { ownedResources } from '@invimport/test-kit/owned'

useSystemClock()

describe('media-removal-session', () => {
  test('the session worker’s Examine lead never sees a removed photo, and examines it once restored', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    own(() => fixture.dispose())
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    // Ready a minute ago, so the Examine quiet period has passed.
    const removed = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, 'Reel', 60)
    const kept = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, 'Tray', 60)
    for (const [photo, text] of [
      [removed, 'LED 0603 red'],
      [kept, '16 MHz crystal'],
    ] as const) {
      await fixture.db.pool.query(
        'INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id) VALUES($1,$2,$3,1,$4,$5)',
        [randomUUID(), batchId, photo.evidence, text, fixture.identity.actor],
      )
    }
    const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
    await media.applied({ kind: 'remove', evidence_ids: [removed.evidence] })

    const root = await mkdtemp(join(tmpdir(), 'removal-worker-test-'))
    const stateRoot = join(root, 'state')
    await mkdir(stateRoot, { mode: 0o700 })
    own(() => rm(root, { recursive: true, force: true }))
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    own(() => server.close())
    const deps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
      toolUrl: server.url,
      drivers: { 'synthetic-session/1': syntheticSessionDriver },
    }
    const observedVersions = async () =>
      (
        await fixture.db.pool.query<{ version: string }>(
          'SELECT DISTINCT evidence_version_id AS version FROM capture_evidence_observation WHERE batch_id=$1',
          [batchId],
        )
      ).rows.map((row) => row.version)
    const leadState = async () =>
      (
        await fixture.db.pool.query<{
          job_id: string
          attempt_id: string
          session_state: string | null
          manifest: string
        }>(
          `SELECT j.id AS job_id, a.id AS attempt_id, s.session_state, convert_from(i.manifest_bytes,'UTF8') AS manifest
           FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
           JOIN agent_session s ON s.attempt_id=a.id JOIN processing_input i ON i.id=a.input_id
           WHERE j.batch_id=$1 AND j.stage='examine'`,
          [batchId],
        )
      ).rows[0]

    await triggerExamine(fixture.writer.pool, fixture.config, {})
    const initial = await leadState()
    assert.ok(initial, 'the lead session is created')
    assert.strictEqual(
      await runSessionTurn(deps, initial.attempt_id, new AbortController().signal),
      'finished',
    )
    const finished = await leadState()
    assert.strictEqual(finished?.session_state, 'finished')
    assert.ok(finished.manifest.includes(kept.version))
    assert.ok(!finished.manifest.includes(removed.version), 'the removed photo is not pinned')
    assert.deepEqual(await observedVersions(), [kept.version])
    const notices = await fixture.db.pool.query(
      "SELECT 1 FROM agent_session_inbox WHERE kind='evidence' AND payload->>'version_id'=$1",
      [removed.version],
    )
    assert.strictEqual(notices.rowCount, 0, 'no evidence notice names the removed photo')

    // Restored, it reaches the lead as new evidence, which the wake sweep examines.
    await media.applied({ kind: 'restore', evidence_ids: [removed.evidence] })
    await triggerExamine(fixture.writer.pool, fixture.config, {})
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    assert.strictEqual(enqueued.length, 1)
    assert.strictEqual(
      await runSessionTurn(deps, initial.attempt_id, new AbortController().signal),
      'finished',
    )
    assert.include(await observedVersions(), removed.version, 'the restored photo is examined')
  })
})
