import { useSystemClock } from '#test/support/clocks.ts'
import { validate, type ProcessingReceiptDto, type ManualPreviewDto } from '@invimport/contracts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { devConfig } from '#/config.ts'
import { processingFixture } from '#test/support/processing.ts'
import { headerWork } from '#/header/work.service.ts'
import { scopedConnectionStatus } from '#/header/binding.service.ts'
import { CredentialHolder } from '#/inventory/credential.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { manualFixture } from '#test/support/manual.ts'
import { grantProcessing } from '#/processing/grants.ts'
import { grantManual } from '#/review/grants.ts'
import { listAgentSessions } from '#/agents/session/sessions.service.ts'
import { startProcessing } from '#/processing/jobs/jobs.service.ts'

useSystemClock()

describe('header-work', () => {
  test('header retains physically occupied cancelled sessions and fences foreign scope', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    try {
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      const capture = await fixture.seedCapture()
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'codex', authentication: 'subscription', model: 'synthetic-only' },
        }),
      )
      const request = {
        schema_version: 'bench-intake-processing/1' as const,
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id],
        stages: ['research' as const],
      }
      const queued = await startProcessing(
        fixture.api.pool,
        fixture.config,
        capture.batch.id,
        randomUUID(),
        request,
      )
      validate('ProcessingReceipt', queued)
      const attemptId = (queued as ProcessingReceiptDto).attempt_ids[0]
      await fixture.db.pool.query('UPDATE processing_attempt SET state=$2 WHERE id=$1', [
        attemptId,
        'cancelled',
      ])
      // The cancelled session's child still holds its slot.
      await fixture.db.pool.query(
        `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at,turn,turn_child)
         VALUES ($1,0,$2,now(),1,'host')
         ON CONFLICT (actor_id,slot_index) DO UPDATE SET attempt_id=EXCLUDED.attempt_id,
           claimed_at=EXCLUDED.claimed_at,turn=EXCLUDED.turn,turn_child=EXCLUDED.turn_child`,
        [fixture.config.actorId, attemptId],
      )
      for (let index = 1; index <= 51; index += 1) {
        const commandId = randomUUID()
        const historicalId = randomUUID()
        await fixture.db.pool.query(
          `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
        SELECT $1,actor_id,target_id,target_context_id,kind,handler_version,$2,queue_name,payload_bytes,payload_digest FROM command WHERE id=(SELECT command_id FROM processing_attempt WHERE id=$3)`,
          [commandId, `header-history-${commandId}`, attemptId],
        )
        await fixture.db.pool.query(
          `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
        SELECT $1,batch_id,job_id,number+$2,input_id,profile_id,$3,channel_digest,'queued' FROM processing_attempt WHERE id=$4`,
          [historicalId, index, commandId, attemptId],
        )
        await fixture.db.pool.query(
          `INSERT INTO agent_session(attempt_id,queued_at,session_state,session_lineage_id)
        SELECT $1,now()+($2 * interval '1 second'),'queued',session_lineage_id
          FROM agent_session WHERE attempt_id=$3`,
          [historicalId, index, attemptId],
        )
      }
      const firstHistory = await listAgentSessions(fixture.api.pool, fixture.config)
      // One row for the job, whose occupied first attempt is beyond its folded earlier attempts.
      assert.strictEqual(firstHistory.sessions.length, 1)
      assert.strictEqual(firstHistory.sessions[0].earlier_attempt_count, 51)
      assert(
        !firstHistory.sessions[0].earlier_attempts.some(
          (attempt) => attempt.attempt_id === attemptId,
        ),
      )
      assert.strictEqual(firstHistory.totals.slots_in_use, 1)
      const config = {
        ...devConfig({
          INTAKE_ORIGIN: 'http://127.0.0.1:4333',
          INTAKE_CREDENTIAL_REF: 'header-fixture',
          INTAKE_DEV_API_KEY: 'fake-only',
        }),
        ...fixture.config,
      }
      const result = await headerWork(fixture.api.pool, config, capture.batch.id)
      assert.strictEqual(result.active_sessions.length, 50)
      assert.strictEqual(result.sessions_truncated, true)
      assert.strictEqual(result.work_truncated, false)
      assert.strictEqual(result.active_sessions[0].state, 'cancelled')
      assert.strictEqual(result.active_sessions[0].occupies_lane, true)
      // No attempt holds the actor's lane; a slot is what a session occupies.
      assert.strictEqual(result.lane_occupied, false)
      assert.strictEqual(result.active_sessions[0].attempt_id, attemptId)
      assert(!JSON.stringify(result).includes('native_session_id'))
      assert.strictEqual(
        (await headerWork(fixture.api.pool, { ...config, actorId: randomUUID() })).active_sessions
          .length,
        0,
      )
      await expect(
        headerWork(fixture.api.pool, { ...config, targetContextId: randomUUID() }),
      ).rejects.toThrow(/target_context_changed/)
    } finally {
      await fixture.dispose()
    }
  })

  test('rotated target context fences cached connection observations', async () => {
    const fixture = await processingFixture()
    try {
      let calls = 0
      const read = scopedConnectionStatus(
        fixture.api.pool,
        fixture.config,
        'https://inventory.example.invalid/',
        async () => {
          calls += 1
          return new Response('{}', { headers: { 'content-type': 'application/json' } })
        },
      )
      assert.strictEqual((await read()).target.state, 'unknown')
      assert.strictEqual((await read.check()).target.state, 'reachable')
      assert.strictEqual((await read()).target.state, 'reachable')
      await fixture.db.pool.query('UPDATE target SET current_context_id=NULL WHERE id=$1', [
        fixture.config.targetId,
      ])
      await expect(read()).rejects.toThrow(/target_context_changed/)
      assert.strictEqual(calls, 1)
      await fixture.db.pool.query('UPDATE target SET current_context_id=$2 WHERE id=$1', [
        fixture.config.targetId,
        fixture.config.targetContextId,
      ])
      let settle: ((value: Response) => void) | undefined
      let started: (() => void) | undefined
      const began = new Promise<void>((resolve) => {
        started = resolve
      })
      const waiting = scopedConnectionStatus(
        fixture.api.pool,
        fixture.config,
        'https://inventory.example.invalid/',
        () => {
          started?.()
          return new Promise<Response>((resolve) => {
            settle = resolve
          })
        },
      )
      const late = waiting.check()
      await began
      await fixture.db.pool.query('UPDATE target SET current_context_id=NULL WHERE id=$1', [
        fixture.config.targetId,
      ])
      settle?.(new Response('{}', { headers: { 'content-type': 'application/json' } }))
      await expect(late).rejects.toThrow(/target_context_changed/)
    } finally {
      await fixture.dispose()
    }
  })

  test('current batch work precedes global work and incomplete step knowledge stays explicit', async () => {
    const fixture = await processingFixture()
    try {
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      const first = await fixture.seedCapture()
      const second = await fixture.seedCapture()
      for (const capture of [first, second]) {
        await startProcessing(fixture.api.pool, fixture.config, capture.batch.id, randomUUID(), {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: capture.batch.revision,
          subject_ids: [capture.packetA.id],
          stages: ['research'],
        })
      }
      const config = {
        ...devConfig({
          INTAKE_ORIGIN: 'http://127.0.0.1:4333',
          INTAKE_CREDENTIAL_REF: 'header-fixture',
          INTAKE_DEV_API_KEY: 'fake-only',
        }),
        ...fixture.config,
      }
      const result = await headerWork(fixture.api.pool, config, second.batch.id)
      assert.strictEqual(result.work[0].batch_id, second.batch.id)
      assert(result.work.some((entry) => entry.batch_id === first.batch.id))
      const current = result.work.find(
        (entry) => entry.kind === 'processing' && entry.batch_id === second.batch.id,
      )
      assert(current && current.kind === 'processing')
      assert.deepEqual(current.steps, [{ stage: 'research', state: 'queued' }])
      assert.strictEqual(current.steps_complete, false)
      assert.strictEqual(result.work_truncated, false)
    } finally {
      await fixture.dispose()
    }
  })

  test('the header counts each step of the open batch and of other batches with live work', async () => {
    const fixture = await processingFixture()
    try {
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      const first = await fixture.seedCapture()
      const second = await fixture.seedCapture()
      await startProcessing(fixture.api.pool, fixture.config, first.batch.id, randomUUID(), {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: first.batch.revision,
        subject_ids: [first.packetA.id],
        stages: ['research'],
      })
      await startProcessing(fixture.api.pool, fixture.config, second.batch.id, randomUUID(), {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: second.batch.revision,
        subject_ids: [second.packetA.id, second.packetB.id],
        stages: ['research'],
      })
      const config = {
        ...devConfig({
          INTAKE_ORIGIN: 'http://127.0.0.1:4333',
          INTAKE_CREDENTIAL_REF: 'header-fixture',
          INTAKE_DEV_API_KEY: 'fake-only',
        }),
        ...fixture.config,
      }
      const none = {
        jobs: 0,
        ready: 0,
        running: 0,
        waiting: 0,
        queued: 0,
        questions: 0,
        failed: 0,
        ready_lots: 0,
      }
      const counted = (result: Awaited<ReturnType<typeof headerWork>>, batchId: string) =>
        result.batch_steps?.find((entry) => entry.batch_id === batchId)?.steps

      const open = await headerWork(fixture.api.pool, config, second.batch.id)
      assert.deepEqual(counted(open, second.batch.id), {
        examine: none,
        research: { ...none, jobs: 2, queued: 2 },
        images: none,
        inventory: none,
      })
      assert.deepEqual(counted(open, first.batch.id)?.research, { ...none, jobs: 1, queued: 1 })

      await fixture.db.pool.query(
        `UPDATE processing_job SET state='ready' WHERE batch_id=$1 AND subject_id=$2`,
        [second.batch.id, second.packetA.id],
      )
      const global = await headerWork(fixture.api.pool, config)
      assert.deepEqual(counted(global, second.batch.id)?.research, {
        ...none,
        jobs: 2,
        ready: 1,
        queued: 1,
        ready_lots: 1,
      })
      validate('HeaderWork', global)
    } finally {
      await fixture.dispose()
    }
  })

  test('retained import approval and dispatch receipts appear without starting execution', async () => {
    const fixture = await manualFixture()
    try {
      await grantProcessing(fixture.db.pool, fixture.api.name, 'api')
      const capture = await fixture.seedCapture()
      const scope = {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      }
      const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
      assert.strictEqual(reviewed.status, 200)
      const prepared = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
      assert.strictEqual(prepared.status, 200)
      const preview = prepared.value.preparation as ManualPreviewDto
      const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      })
      assert.strictEqual(approved.status, 200)
      const result = await headerWork(
        fixture.api.pool,
        { ...fixture.config, channelSecret: 'synthetic-header-channel-only-0000000000000000' },
        capture.batch.id,
      )
      const run = result.work.find((entry) => entry.kind === 'import')
      assert(run && run.kind === 'import')
      assert.deepEqual(run.steps, [
        { name: 'approval', state: 'confirmed' },
        { name: 'dispatch', state: 'not_requested' },
        { name: 'inventory', state: 'none' },
      ])
      assert.strictEqual(run.steps_complete, false)
      assert.strictEqual(result.active_sessions.length, 0)
    } finally {
      await fixture.dispose()
    }
  })

  test('an answer the token changed under, during the final context check, is not returned', async () => {
    const fixture = await processingFixture()
    try {
      const holder = new CredentialHolder('environment-token-synthetic', null)
      let fenceQueries = 0
      let swap: () => void = () => undefined
      // Counts the scoped reader's context checks; the token changes during the second.
      const pool = new Proxy(fixture.api.pool, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver)
          if (property !== 'query') {
            return typeof value === 'function' ? value.bind(target) : value
          }
          return (...args: unknown[]) => {
            fenceQueries += 1
            if (fenceQueries === 2) {
              swap()
            }
            return (value as (...input: unknown[]) => unknown).apply(target, args)
          }
        },
      })
      const status = scopedConnectionStatus(
        pool,
        fixture.config,
        'https://inventory.example.invalid/',
        async () =>
          new Response('{}', {
            status: holder.state().credential_source === 'saved' ? 200 : 401,
            headers: { 'content-type': 'application/json' },
          }),
        undefined,
        holder,
      )
      swap = () => {
        holder.replace({ token: 'replacement', savedAt: '2026-11-19T00:00:00.000Z' })
        status.reset()
      }

      const answer = await status()

      // The refusal of the old token is not handed out once the new one is in use.
      assert.strictEqual(answer.target.failure_code, null)
      assert.strictEqual(answer.target.freshness, 'unobserved')
      assert.strictEqual(answer.target.credential_source, 'saved')
    } finally {
      await fixture.dispose()
    }
  })
})
