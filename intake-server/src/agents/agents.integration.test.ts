import { useSystemClock } from '#test/support/clocks.ts'
import { validate, type ProcessingReceiptDto } from '@invimport/contracts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingFixture } from '#test/support/processing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { listAgentSessions } from '#/agents/session/sessions.service.ts'
import { acquireAgentSupervisor } from '#/agents/worker.service.ts'
import { startProcessing } from '#/processing/jobs/jobs.service.ts'
useSystemClock()

describe('agents', () => {
  const first = {
    provider: 'codex',
    authentication: 'subscription',
    model: 'gpt-test-one',
  } as const

  test('a second native supervisor cannot acquire the actor lock even with no queued work', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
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
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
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
      const ids = new Set<string>()
      for (let index = 0; index < 53; index++) {
        const queued = receipt(
          await startProcessing(fixture.api.pool, fixture.config, capture.batch.id, randomUUID(), {
            schema_version: 'bench-intake-processing/1',
            expected_capture_revision: capture.batch.revision,
            subject_ids: [capture.packetA.id],
            stages: ['research'],
          }),
        )
        ids.add(queued.attempt_ids[0])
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
