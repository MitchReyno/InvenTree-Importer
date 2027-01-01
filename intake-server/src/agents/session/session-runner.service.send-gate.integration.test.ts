import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, type TestContext, describe } from 'vitest'
import { selectedProfile, testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PoolClient } from 'pg'
import { formedBatch, photoWithNote } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import {
  runSessionTurn,
  type SessionDriverContext,
} from '#/agents/session/session-runner.service.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { transaction } from '#/db/database.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { captureService } from '#/capture/capture.service.ts'

useSystemClock()

describe('send-gate-sequence', () => {
  /** What can land in a gap between the calls a VM turn makes before its command is sent. */
  type GateEvent = 'none' | 'cancel' | 'hold' | 'locked'
  const EVENTS: GateEvent[] = ['none', 'cancel', 'hold', 'locked']

  /**
   * One turn of a `/7` Research session whose driver does what the shared-VM coordinator does:
   * records the VM child, then sends its command through the send gate. `beforeChild` lands
   * before the child is recorded, `beforeSend` between recording it and the send.
   */
  async function gatedTurn(t: TestContext, beforeChild: GateEvent, beforeSend: GateEvent) {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    const writers: PoolClient[] = []
    const land = async (event: GateEvent) => {
      if (event === 'cancel') {
        const revision = await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [research.job_id],
        )
        await cancelProcessing(
          fixture.api.pool,
          fixture.config,
          batchId,
          research.job_id,
          randomUUID(),
          {
            expected_revision: revision.rows[0].revision,
            attempt_id: research.attempt_id!,
          },
        )
      } else if (event === 'hold') {
        // Through the writer holding the row, if one is: its own change, committed with it.
        await (writers.at(-1) ?? fixture.db.pool).query(
          'UPDATE processing_match SET identity_revision = identity_revision + 1 WHERE lot_id=$1',
          [lot.id],
        )
      } else if (event === 'locked' && !writers.length) {
        // A Match writer holding the lot's row across the send, released once the turn has settled.
        const writer = await fixture.db.pool.connect()
        writers.push(writer)
        await writer.query('BEGIN')
        await writer.query('SELECT 1 FROM processing_match WHERE lot_id=$1 FOR UPDATE', [lot.id])
      }
    }
    let sent = 0
    const deps = {
      ...batch.deps,
      drivers: {
        'synthetic-session/1': async (_turn: unknown, context: SessionDriverContext) => {
          await land(beforeChild)
          await context.recordChild!({ kind: 'vm', command: '{}' })
          await land(beforeSend)
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    let settled: string
    try {
      settled = await runSessionTurn(
        deps as never,
        research.attempt_id!,
        AbortSignal.timeout(30000),
      )
    } catch (error) {
      settled = 'threw:' + (error as Error).message
    } finally {
      for (const writer of writers) {
        await writer.query('COMMIT')
        writer.release()
      }
    }
    const attempt = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [research.attempt_id],
    )
    return { sent, settled, attempt: attempt.rows[0].state }
  }

  test(
    'a VM turn sends only when, at the send, its attempt runs and Match allows it',
    { timeout: 600000 },
    async (t) => {
      // Singles in quick/ci; full event-pair cross-product nightly in Deep.
      const pairs = selectedProfile() === 'deep'
      for (const beforeChild of EVENTS) {
        for (const beforeSend of EVENTS) {
          if (!pairs && beforeChild !== 'none' && beforeSend !== 'none') {
            continue
          }
          const sequence = `beforeChild=${beforeChild} beforeSend=${beforeSend}`
          const { sent, settled, attempt } = await gatedTurn(t, beforeChild, beforeSend)
          const landed = [beforeChild, beforeSend].filter((event) => event !== 'none')
          const detail = `${sequence}: sent=${sent} settled=${settled} attempt=${attempt}`
          if (!landed.length) {
            assert.strictEqual(sent, 1, detail)
            continue
          }
          // Anything that landed before the send stops it.
          assert.strictEqual(sent, 0, detail)
          if (landed.includes('cancel')) {
            assert.strictEqual(attempt, 'cancelled', detail)
          } else {
            // A Match hold or a writer holding the row puts the turn back, unsent.
            assert.strictEqual(settled, 'queued', detail)
            assert.strictEqual(attempt, 'queued', detail)
          }
        }
      }
    },
  )

  /** The Examine lead's turn, which Match doesn't gate: a cancellation is the only event. */
  async function gatedLeadTurn(t: TestContext, beforeChild: GateEvent, beforeSend: GateEvent) {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    testCleanup(t).after(() => fixture.dispose())
    fixture.config.syntheticRoute = 'local'
    const capture = await fixture.seedCapture()
    await photoWithNote(fixture, capture.batch.id, 'Tray', 'LED 0603 red ×500')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    const {
      rows: [lead],
    } = await fixture.db.pool.query<{ job_id: string; attempt_id: string; revision: string }>(
      `SELECT j.id AS job_id, j.current_attempt_id AS attempt_id, j.revision::text AS revision
     FROM processing_job j WHERE j.batch_id=$1 AND j.stage='examine'`,
      [capture.batch.id],
    )
    const land = async (event: GateEvent) => {
      if (event === 'cancel') {
        const revision = await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [lead.job_id],
        )
        await cancelProcessing(
          fixture.api.pool,
          fixture.config,
          capture.batch.id,
          lead.job_id,
          randomUUID(),
          { expected_revision: revision.rows[0].revision, attempt_id: lead.attempt_id },
        )
      }
    }
    let sent = 0
    const stateRoot = await mkdtemp(join(tmpdir(), 'bench-send-gate-'))
    testCleanup(t).after(() => rm(stateRoot, { recursive: true, force: true }))
    const deps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
      // The stub driver sends nothing to the tool server.
      toolUrl: 'http://127.0.0.1:1/mcp',
      drivers: {
        'synthetic-session/1': async (_turn: unknown, context: SessionDriverContext) => {
          await land(beforeChild)
          await context.recordChild!({ kind: 'vm', command: '{}' })
          await land(beforeSend)
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    try {
      await runSessionTurn(deps as never, lead.attempt_id, AbortSignal.timeout(30000))
    } catch {
      // A cancellation can settle the turn by throwing; the attempt's state below is what counts.
    }
    const attempt = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [lead.attempt_id],
    )
    return { sent, attempt: attempt.rows[0].state }
  }

  test('a lead turn cancelled before its send sends nothing', { timeout: 300000 }, async (t) => {
    const pairs = selectedProfile() === 'deep'
    for (const beforeChild of ['none', 'cancel'] as const) {
      for (const beforeSend of ['none', 'cancel'] as const) {
        if (!pairs && beforeChild !== 'none' && beforeSend !== 'none') {
          continue
        }
        const { sent, attempt } = await gatedLeadTurn(t, beforeChild, beforeSend)
        const detail = `beforeChild=${beforeChild} beforeSend=${beforeSend}: sent=${sent} attempt=${attempt}`
        if (beforeChild === 'none' && beforeSend === 'none') {
          assert.strictEqual(sent, 1, detail)
        } else {
          assert.strictEqual(sent, 0, detail)
          assert.strictEqual(attempt, 'cancelled', detail)
        }
      }
    }
  })

  test('a photo note edit that starts during the send waits until the frame has gone', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const {
      rows: [photo],
    } = await fixture.db.pool.query<{ evidence_id: string }>(
      'SELECT evidence_id FROM media_evidence_note WHERE batch_id=$1 LIMIT 1',
      [batchId],
    )
    const editNote = async () => {
      const revision = await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM media_batch WHERE batch_id=$1',
        [batchId],
      )
      await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
        expected_revision: revision.rows[0].revision,
        change: {
          kind: 'evidence_note',
          evidence_id: photo.evidence_id,
          text: 'Two reels, not one',
        },
      })
    }
    let edit: Promise<void> | undefined
    let raced: string | undefined
    const deps = {
      ...batch.deps,
      drivers: {
        'synthetic-session/1': async (_turn: unknown, context: SessionDriverContext) => {
          await context.recordChild!({ kind: 'vm', command: '{}' })
          await context.sendGate!(async () => {
            // The operator saves the note while the frame is being written.
            edit = editNote()
            raced = await Promise.race([
              edit.then(() => 'committed'),
              delay(1000).then(() => 'waiting'),
            ])
          })
        },
      },
    }
    await runSessionTurn(deps as never, research.attempt_id!, AbortSignal.timeout(30000))
    // The edit can't change what the send decided until the frame has gone; then it commits.
    assert.strictEqual(raced, 'waiting')
    await edit
  })

  test('a fresh Examine turn whose photo is removed before the send is put back and opens without it', async (t) => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    testCleanup(t).after(() => fixture.dispose())
    fixture.config.syntheticRoute = 'local'
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    await photoWithNote(fixture, batchId, 'Tray', 'LED 0603 red ×500')
    const removed = await photoWithNote(fixture, batchId, 'Reel', 'Capacitor 100n ×4000')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    const {
      rows: [lead],
    } = await fixture.db.pool.query<{ attempt_id: string }>(
      `SELECT current_attempt_id AS attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'`,
      [batchId],
    )
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const openings: string[] = []
    let sent = 0
    const stateRoot = await mkdtemp(join(tmpdir(), 'bench-send-gate-'))
    testCleanup(t).after(() => rm(stateRoot, { recursive: true, force: true }))
    const deps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
      toolUrl: 'http://127.0.0.1:1/mcp',
      drivers: {
        'synthetic-session/1': async (turn: { text: string }, context: SessionDriverContext) => {
          openings.push(turn.text)
          // The operator removes a photo while the turn waits for a peer.
          if (openings.length === 1) {
            const revision = await fixture.db.pool.query<{ revision: string }>(
              'SELECT revision::text FROM media_batch WHERE batch_id=$1',
              [batchId],
            )
            await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
              expected_revision: revision.rows[0].revision,
              change: { kind: 'remove', evidence_ids: [removed.evidence] },
            })
          }
          await context.recordChild!({ kind: 'vm', command: '{}' })
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    assert.strictEqual(
      await runSessionTurn(deps as never, lead.attempt_id, AbortSignal.timeout(30000)),
      'queued',
    )
    assert.ok(openings[0].includes(removed.evidence))
    assert.strictEqual(sent, 0)
    // Claimed again, the opening leaves the removed photo out.
    await runSessionTurn(deps as never, lead.attempt_id, AbortSignal.timeout(30000))
    assert.strictEqual(sent, 1)
    assert.ok(!openings[1].includes(removed.evidence))
  })

  test('a chat sent while a VM turn waits to send puts it back, and its next prompt counts it', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    const prompts: number[] = []
    let sent = 0
    const deps = {
      ...batch.deps,
      drivers: {
        'synthetic-session/1': async (turn: { text: string }, context: SessionDriverContext) => {
          prompts.push((JSON.parse(turn.text) as { pending_inbox: number }).pending_inbox)
          // Each claim mounts a different version, as when the selection changed in between.
          const version_id = String(prompts.length).repeat(32)
          await context.recordChild!(
            { kind: 'vm', command: '{}' },
            { provider: 'claude', authentication: 'subscription', version_id },
          )
          // The operator sends a chat after the prompt was built and before it goes out.
          if (prompts.length === 1) {
            await transaction(fixture.api.pool, (client) =>
              appendSessionInbox(client, {
                binding: fixture.config,
                lineageId: research.job_id,
                actorId: fixture.config.actorId,
                idempotencyKey: randomUUID(),
                kind: 'chat',
                payload: { text: 'Count the reels again.' },
              }),
            )
          }
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    assert.strictEqual(
      await runSessionTurn(deps as never, research.attempt_id!, AbortSignal.timeout(30000)),
      'queued',
    )
    assert.strictEqual(sent, 0)
    const mounted = async () =>
      (
        await fixture.db.pool.query<{ version_id: string }>(
          'SELECT version_id FROM agent_attempt_credential WHERE attempt_id=$1',
          [research.attempt_id],
        )
      ).rows.map((row) => row.version_id)
    // The turn put back mounted nothing a provider saw, and its number is used again.
    assert.deepEqual(await mounted(), [])
    await runSessionTurn(deps as never, research.attempt_id!, AbortSignal.timeout(30000))
    assert.strictEqual(sent, 1)
    assert.deepEqual(prompts, [0, 1])
    assert.deepEqual(await mounted(), ['2'.repeat(32)])
  })

  test('a lead whose batch is archived before the send is put back unsent, holding no slot', async (t) => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    testCleanup(t).after(() => fixture.dispose())
    fixture.config.syntheticRoute = 'local'
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    await photoWithNote(fixture, batchId, 'Tray', 'LED 0603 red ×500')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    const {
      rows: [lead],
    } = await fixture.db.pool.query<{ attempt_id: string }>(
      `SELECT current_attempt_id AS attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'`,
      [batchId],
    )
    let sent = 0
    const stateRoot = await mkdtemp(join(tmpdir(), 'bench-send-gate-'))
    testCleanup(t).after(() => rm(stateRoot, { recursive: true, force: true }))
    const deps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
      toolUrl: 'http://127.0.0.1:1/mcp',
      drivers: {
        'synthetic-session/1': async (_turn: unknown, context: SessionDriverContext) => {
          await context.recordChild!({ kind: 'vm', command: '{}' })
          // The operator archives the batch while the lead waits for a VM peer.
          const repository = captureService(fixture.api.pool, fixture.config)
          const current = await repository.read(batchId)
          await repository.edit(batchId, randomUUID(), {
            expected_revision: current.revision,
            change: { kind: 'batch', archived: true },
          })
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    const settled = await runSessionTurn(deps as never, lead.attempt_id, AbortSignal.timeout(30000))
    assert.strictEqual(sent, 0)
    assert.strictEqual(settled, 'queued')
    const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      lead.attempt_id,
    ])
    assert.strictEqual(slots.rowCount, 0)
  })
})
