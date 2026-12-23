import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { manualProcess } from '#test/support/manual-process.ts'
import { seedPhoto } from '#test/support/sessions.ts'

useSystemClock()

describe('stage-replacement', () => {
  for (const route of ['local', 'bridge'] as const) {
    test(`the direct API replaces a synthetic lead on the ${route} route with the profile unset`, async (t) => {
      const fixture = await manualProcess(
        undefined,
        { media: true, stageInputs: route === 'local' },
        ownedResources(t),
      )
      const channelSecret = 'disposable-synthetic-channel-secret'
      await fixture.startWeb({
        INTAKE_PROCESSING_PROFILE: undefined,
        INTAKE_PROCESSING_CHANNEL_SECRET: channelSecret,
      })
      // What the web process itself seals, before any lead sets a batch's version: `/6` starts
      // Research at once, and `/7` only once Match has settled.
      const fresh = (await fixture.seedCapture()).batch
      const started = await fixture.http(`/batches/${fresh.id}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: fresh.revision,
        subject_ids: [fresh.lots[0].id],
        stages: ['research'],
      })
      assert.strictEqual(started.status, route === 'local' ? 409 : 202)
      if (route === 'local') {
        assert.strictEqual((started.value as { code: string }).code, 'match_waiting')
      }

      const { batch } = await fixture.seedCapture()
      await seedPhoto(fixture, batch.id, { width: 768, height: 512 }, 'label', 60)
      const config = {
        ...fixture.config,
        channelSecret,
        profileId: 'synthetic-session/1' as const,
        syntheticRoute: route,
      }
      const triggered = await triggerExamine(fixture.db.pool, config, {
        quietMs: 0,
      })
      assert.strictEqual(triggered.created.length, 1)
      const jobs = await fixture.db.pool.query<{
        id: string
        revision: string
        current_attempt_id: string
      }>(
        "SELECT id, revision::text, current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
        [batch.id],
      )
      const job = jobs.rows[0]
      await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
        job.current_attempt_id,
      ])
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
        [job.current_attempt_id],
      )
      const response = await fixture.http(`/batches/${batch.id}/processing/${job.id}/replacement`, {
        expected_revision: job.revision,
        expected_capture_revision: batch.revision,
        attempt_id: job.current_attempt_id,
      })
      assert.strictEqual(response.status, 202, JSON.stringify(response.value))
      const attempts = await fixture.db.pool.query<{
        id: string
        manifest_bytes: Buffer
        manifest_digest: Buffer
      }>(
        'SELECT a.id,i.manifest_bytes,i.manifest_digest FROM processing_attempt a JOIN processing_input i ON i.id=a.input_id WHERE a.job_id=$1 ORDER BY a.number',
        [job.id],
      )
      assert.strictEqual(attempts.rowCount, 2)
      for (const row of attempts.rows) {
        const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
        assert.strictEqual(input.profile_id, 'synthetic-session/1')
        assert.strictEqual(
          input.schema_version,
          route === 'local' ? 'bench-intake-input/7' : 'bench-intake-input/6',
        )
        if (input.schema_version === 'bench-intake-input/7')
          assert.strictEqual(input.session_route, 'local')
      }
    })
  }
})
