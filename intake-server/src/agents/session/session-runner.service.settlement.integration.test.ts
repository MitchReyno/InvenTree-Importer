import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { deliverInstructions } from '#/agents/instructions.service.ts'
import {
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
  type SessionDriverContext,
} from './session-runner.service.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  sealedInput,
  stageInput,
  packDigest,
  successorOf,
  recording,
} from '#test/support/stage-briefs.ts'

useSystemClock()

describe('claiming and settling a stage turn', () => {
  test('the claim checks the sealed stage pack and tool profile; a retained /6 input keeps its binding', async (t) => {
    const legacy = await formedBatch(t)
    // The switch turns on after the batch's attempts were sealed as `/6`.
    legacy.fixture.config.syntheticRoute = 'local'
    const seen: { instructions: string; tools: string[] }[] = []
    const deps = { ...legacy.deps, drivers: { 'synthetic-session/1': recording(seen) } }
    const { row } = await successorOf(legacy, 'led 0603 red', 'research')
    assert.strictEqual(
      (await sealedInput(legacy.fixture, row.attempt_id)).manifest.schema_version,
      'bench-intake-input/6',
    )
    assert.strictEqual(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const profile = await legacy.fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_profile WHERE id='synthetic-session/1'",
    )
    assert.strictEqual(seen[0].instructions, profile.rows[0].text)
    assert.strictEqual(seen[0].tools.includes('read_lot'), false)

    const stage = await formedBatch(t, { stageInputs: true })
    const stageDeps = { ...stage.deps, drivers: { 'synthetic-session/1': recording(seen) } }
    const { row: stageRow } = await successorOf(stage, 'led 0603 red', 'research')
    // A paired synthetic worker must leave this local input and its capacity for the right worker.
    const bridge = {
      ...stageDeps,
      config: { ...stageDeps.config, syntheticRoute: 'bridge' as const },
    }
    assert.strictEqual(
      await runSessionTurn(bridge, stageRow.attempt_id, new AbortController().signal),
      'queued',
    )
    assert.strictEqual(seen.length, 1)
    const untouched = await stage.fixture.db.pool.query(
      'SELECT turn_count::text, EXISTS (SELECT 1 FROM agent_slot WHERE attempt_id=$1) AS held FROM agent_session WHERE attempt_id=$1',
      [stageRow.attempt_id],
    )
    assert.deepEqual(untouched.rows, [{ turn_count: '0', held: false }])
    assert.strictEqual(
      await runSessionTurn(stageDeps, stageRow.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const pack = await stage.fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_stage_instructions WHERE profile_id='synthetic-session/1' AND stage='research'",
    )
    assert.strictEqual(seen[1].instructions, `${profile.rows[0].text}\n\n${pack.rows[0].text}`)
    assert.ok(seen[1].tools.includes('read_lot'))

    // A sealed stage pack digest that doesn't match the stored pack is refused at claim.
    const { row: images } = await successorOf(stage, 'led 0603 red', 'images')
    const input = await sealedInput(stage.fixture, images.attempt_id)
    const tampered = {
      ...stageInput(input.manifest),
      stage_instructions_sha256: await packDigest(stage.fixture, 'research'),
    }
    const bytes = Buffer.from(canonicalRecord(tampered))
    const { createHash } = await import('node:crypto')
    await stage.fixture.db.pool.query(
      'ALTER TABLE processing_input DISABLE TRIGGER processing_input_immutable',
    )
    await stage.fixture.db.pool.query(
      'UPDATE processing_input SET manifest_bytes=$2,manifest_digest=$3 WHERE id=$1',
      [input.inputId, bytes, createHash('sha256').update(bytes).digest()],
    )
    await stage.fixture.db.pool.query(
      'ALTER TABLE processing_input ENABLE TRIGGER processing_input_immutable',
    )
    await expect(
      runSessionTurn(stage.deps, images.attempt_id, new AbortController().signal),
    ).rejects.toThrow(/agent_input_invalid/)
  })

  test('a turn’s settlement waits for an ungroup holding the batch and doesn’t requeue for its withdrawal', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = async () =>
      (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM media_batch WHERE batch_id=$1',
          [batchId],
        )
      ).rows[0].revision
    const grouped = (await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: await revision(),
      change: { kind: 'group', label: 'Shelf' },
    })) as MediaSnapshotDto
    const group = grouped.groups[0].id
    const holder = await fixture.db.pool.connect()
    let locked!: () => void
    const holding = new Promise<void>((resolve) => {
      locked = resolve
    })
    // As the turn ends, a group instruction arrives and an ungroup holding the batch withdraws it.
    const racing = {
      ...deps,
      drivers: {
        'synthetic-session/1': async (
          turn: Parameters<SessionDriver>[0],
          context: SessionDriverContext,
        ) => {
          await syntheticSessionDriver(turn, context)
          await fixture.db.pool.query(
            `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
           VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3)`,
            [batchId, group, fixture.identity.actor],
          )
          await deliverInstructions(fixture.api.pool, fixture.config, batchId)
          await holder.query('BEGIN')
          await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [batchId])
          await holder.query(
            `INSERT INTO agent_session_inbox_withdrawal(item_id)
           SELECT id FROM agent_session_inbox WHERE session_lineage_id=$1 AND payload->>'group_id'=$2`,
            [row.job_id, group],
          )
          locked()
        },
      },
    }
    // Released in the test, not an after hook: those run in order, the fixture's dispose first.
    try {
      const turn = runSessionTurn(racing, row.attempt_id, new AbortController().signal)
      // Settlement must wait on the batch row; without that it would requeue for the item.
      await holding
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      for (let tries = 0; ; tries++) {
        const blocked = await fixture.db.pool.query(
          `SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,
          [holderPid],
        )
        if (blocked.rowCount) {
          break
        }
        assert.ok(tries < 200, 'settlement never waited on the batch')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query('COMMIT')
      assert.notStrictEqual(await turn, 'queued')
      const state = await fixture.db.pool.query<{ session_state: string }>(
        'SELECT session_state FROM agent_session WHERE attempt_id=$1',
        [row.attempt_id],
      )
      assert.notStrictEqual(state.rows[0].session_state, 'queued')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
  })
})
