import { useSystemClock } from '#test/support/clocks.ts'
import { validate, type ProcessingReceiptDto } from '@invimport/contracts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingFixture } from '#test/support/processing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { triggeredLeads } from '#test/support/sessions.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { listAgentSessions } from '#/agents/session/sessions.service.ts'
import { acquireAgentSupervisor } from '#/agents/worker.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
useSystemClock()

describe('agents', () => {
  const first = {
    provider: 'codex',
    authentication: 'subscription',
    model: 'gpt-test-one',
  } as const

  test('a second native supervisor cannot acquire the actor lock even with no queued work', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/3' })
    try {
      const { owner } = await acquireAgentSupervisor(fixture.runner.pool, fixture.config, {})
      try {
        await expect(
          acquireAgentSupervisor(fixture.runner.pool, fixture.config, {}),
        ).rejects.toMatchObject({
          message: 'agent_supervisor_already_running',
        })
      } finally {
        owner.release(true)
      }
      const replacement = await acquireAgentSupervisor(fixture.runner.pool, fixture.config, {})
      replacement.owner.release(true)
    } finally {
      await fixture.dispose()
    }
  })

  function receipt(value: unknown): ProcessingReceiptDto {
    validate('ProcessingReceipt', value)
    return value as ProcessingReceiptDto
  }

  test('session history pages every retained attempt in queue order and refuses identity edits', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/3' })
    try {
      const capture = await fixture.seedCapture()
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: first,
        }),
      )
      const [lead] = await triggeredLeads(fixture, [capture.batch.id])
      const { revision } = (await fixture.http(`/batches/${capture.batch.id}`)).value as {
        revision: string
      }
      const ids = new Set([lead.attempt])
      let attempt = lead.attempt
      for (let index = 1; index < 53; index++) {
        // A session whose conversation can't resume, which Start fresh replaces.
        await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
          attempt,
        ])
        await fixture.db.pool.query(
          "UPDATE agent_session SET session_state='resume_unavailable' WHERE attempt_id=$1",
          [attempt],
        )
        const job = await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [lead.job],
        )
        const replaced = receipt(
          await replaceSession(
            fixture.api.pool,
            fixture.config,
            capture.batch.id,
            lead.job,
            randomUUID(),
            {
              expected_capture_revision: revision,
              expected_revision: job.rows[0].revision,
              attempt_id: attempt,
            },
          ),
        )
        attempt = replaced.attempt_ids[0]
        ids.add(attempt)
      }
      // Fifty-three attempts of one job would have spanned two attempt pages; they are one row.
      const newest = await listAgentSessions(fixture.api.pool, fixture.config)
      assert.strictEqual(newest.sessions.length, 1)
      assert.strictEqual(newest.next_before, null)
      const [row] = newest.sessions
      assert.strictEqual(row.attempt_number, 53)
      assert.strictEqual(row.earlier_attempt_count, 52)
      assert.deepEqual(
        row.earlier_attempts.map((attempt) => attempt.number),
        Array.from({ length: 20 }, (_, index) => 52 - index),
      )
      const all = [row, ...row.earlier_attempts]
      assert.ok(all.every((attempt) => ids.has(attempt.attempt_id)))
      assert.ok(
        all.every((attempt, index) => index === 0 || attempt.queued_at <= all[index - 1].queued_at),
      )
      await expect(
        fixture.db.pool.query(
          "UPDATE agent_session SET queued_at=queued_at + interval '1 second' WHERE attempt_id=$1",
          [all[0].attempt_id],
        ),
      ).rejects.toThrow(/agent_session_identity_immutable/)
    } finally {
      await fixture.dispose()
    }
  })
})
