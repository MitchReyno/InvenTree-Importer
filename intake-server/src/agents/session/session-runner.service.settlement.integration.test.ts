import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import {
  recording,
  stageInput,
  successorOf,
  sealedInput,
  packDigest,
  historyInstructions,
} from '#test/support/stage-briefs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { canonicalRecord } from '@invimport/contracts/json'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { expectedToolProfile, stagePacks } from '#/processing/stage-policy.service.ts'
import {
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
  type SessionDriverContext,
  queueSessionResume,
} from './session-runner.service.ts'
import { STAGE_ONLY_PROFILES, attemptInput, packText } from '#test/support/stage-profile.ts'
import type { MediaSnapshotDto, MediaEditDto } from '@invimport/contracts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { deliverInstructions } from '#/agents/instructions.service.ts'
import { transaction } from '#/db/database.ts'

useSystemClock()

describe('claiming a stage session’s sealed pack', () => {
  async function profileText(fixture: Fixture, profileId: string) {
    const rows = await fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_profile WHERE id=$1",
      [profileId],
    )
    return rows.rows[0].text
  }

  for (const profileId of STAGE_ONLY_PROFILES) {
    test(`a ${profileId} session seals its stage pack, and the claim checks it`, async (t) => {
      // Registered before the batch, so a stalled turn is joined before its database goes.
      const own = ownedResources(t)
      const batch = await formedBatch(t, { stageInputs: true, profileId })
      const { fixture, leadAttempt } = batch
      const lead = stageInput((await attemptInput(fixture, leadAttempt)).manifest)
      assert.strictEqual(lead.profile_id, profileId)
      assert.strictEqual(lead.instruction_version, profileId)
      assert.strictEqual(
        lead.tool_profile_version,
        expectedToolProfile(profileId, lead.schema_version),
      )
      assert.strictEqual(lead.stage_instructions_sha256, stagePacks[profileId]!.examine)
      if (profileId === 'native-agent/3') {
        assert.strictEqual(lead.session_route, 'local')
        assert.deepEqual(lead.web, { public_pages: false, prefer_datasheets: false })
      }

      const seen: { instructions: string; tools: string[] }[] = []
      const deps = { ...batch.deps, drivers: { [profileId]: recording(seen) } }
      const { row: research } = await successorOf(batch, 'led 0603 red', 'research')
      const sealed = stageInput((await attemptInput(fixture, research.attempt_id)).manifest)
      assert.strictEqual(sealed.stage_instructions_sha256, stagePacks[profileId]!.research)
      await ownedTask(own, (signal) => runSessionTurn(deps, research.attempt_id, signal))
      const base = await profileText(fixture, profileId)
      assert.strictEqual(
        seen[0].instructions,
        `${base}\n\n${await packText(fixture, profileId, 'research')}`,
      )
      assert.ok(seen[0].tools.includes('read_lot'))
      assert.ok(seen[0].tools.includes('read_guide'))
      assert.ok(seen[0].tools.includes('read_vocabulary'))

      // A sealed pack digest that doesn't match the stored pack is refused at claim.
      const { row: images } = await successorOf(batch, 'led 0603 red', 'images')
      const input = await attemptInput(fixture, images.attempt_id)
      const tampered = {
        ...stageInput(input.manifest),
        stage_instructions_sha256: stagePacks[profileId]!.research,
      }
      const bytes = Buffer.from(canonicalRecord(tampered))
      await fixture.db.pool.query(
        'ALTER TABLE processing_input DISABLE TRIGGER processing_input_immutable',
      )
      await fixture.db.pool.query(
        'UPDATE processing_input SET manifest_bytes=$2,manifest_digest=$3 WHERE id=$1',
        [input.inputId, bytes, createHash('sha256').update(bytes).digest()],
      )
      await fixture.db.pool.query(
        'ALTER TABLE processing_input ENABLE TRIGGER processing_input_immutable',
      )
      await expect(
        ownedTask(own, (signal) => runSessionTurn(batch.deps, images.attempt_id, signal)),
      ).rejects.toThrow(/agent_input_invalid/)
    })
  }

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

  describe('an instruction read before an ungroup', () => {
    test('a /7 session keeps an instruction it read before the ungroup, and isn’t woken by a withdrawn one', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, deps, batchId } = batch
      const { row } = await successorOf(batch, 'led 0603 red', 'research')
      // The session runs, reading the batch's instruction, and waits on its question.
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,NULL,1,'Count every reel',$2)`,
        [batchId, fixture.identity.actor],
      )
      await deliverInstructions(fixture.api.pool, fixture.config, batchId)
      assert.strictEqual(
        await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
        'waiting_input',
      )
      // A group instruction arrives after; then its group is ungrouped before the session reads it.
      await grantMedia(fixture.db.pool, fixture.api.name, 'api')
      const revision = async () =>
        (
          await fixture.db.pool.query<{ revision: string }>(
            'SELECT revision::text FROM media_batch WHERE batch_id=$1',
            [batchId],
          )
        ).rows[0].revision
      const media = async (change: MediaEditDto['change']) =>
        (await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: await revision(),
          change,
        })) as MediaSnapshotDto
      const grouped = await media({ kind: 'group', label: 'Shelf' })
      const group = grouped.groups[0].id
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3)`,
        [batchId, group, fixture.identity.actor],
      )
      await deliverInstructions(fixture.api.pool, fixture.config, batchId)
      await media({ kind: 'ungroup', group_id: group })
      // Nothing left to deliver: the wake doesn't resume it.
      const resumed = await transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, row.job_id),
      )
      assert.strictEqual(resumed, undefined)
      // The instruction it read stays in its history; the withdrawn one isn't there.
      assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), [
        'Count every reel',
      ])

      const groupInstruction = async (label: string, text: string) => {
        const made = await media({ kind: 'group', label })
        const id = made.groups.find((item) => item.label === label)!.id
        await fixture.db.pool.query(
          `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,$2,1,$3,$4)`,
          [batchId, id, text, fixture.identity.actor],
        )
        await deliverInstructions(fixture.api.pool, fixture.config, batchId)
        return id
      }

      // A wake racing an ungroup that holds the batch waits for it, then sees the withdrawal.
      const bin = await groupInstruction('Bin', 'Keep the bin apart')
      const holder = await fixture.db.pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [batchId])
        await holder.query(
          `INSERT INTO agent_session_inbox_withdrawal(item_id)
       SELECT id FROM agent_session_inbox WHERE session_lineage_id=$1 AND payload->>'group_id'=$2`,
          [row.job_id, bin],
        )
        const waking = transaction(fixture.runner.pool, (client) =>
          queueSessionResume(client, row.job_id),
        )
        // Wait until the wake is blocked on the batch row, so the ordering is the one under test.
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
          assert.ok(tries < 100, 'the wake never waited on the batch')
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        await holder.query('COMMIT')
        assert.strictEqual(await waking, undefined)
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined)
        holder.release()
      }

      // Queued for an item withdrawn before its claim, the session goes back to waiting, no turn run.
      const drawer = await groupInstruction('Drawer', 'Check the drawer')
      const queued = await transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, row.job_id),
      )
      assert.strictEqual(queued, row.attempt_id)
      const turns = async () =>
        (
          await fixture.db.pool.query<{ turn_count: string; session_state: string }>(
            'SELECT turn_count::text, session_state FROM agent_session WHERE attempt_id=$1',
            [row.attempt_id],
          )
        ).rows[0]
      const before = await turns()
      await media({ kind: 'ungroup', group_id: drawer })
      assert.strictEqual(
        await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
        'waiting_input',
      )
      assert.deepEqual(await turns(), {
        turn_count: before.turn_count,
        session_state: 'waiting_input',
      })

      // An interrupted session woken for an item withdrawn before its claim stays interrupted.
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='interrupted' WHERE attempt_id=$1",
        [row.attempt_id],
      )
      const crate = await groupInstruction('Crate', 'Mind the crate')
      assert.strictEqual(
        await transaction(fixture.runner.pool, (client) => queueSessionResume(client, row.job_id)),
        row.attempt_id,
      )
      await media({ kind: 'ungroup', group_id: crate })
      assert.strictEqual(
        await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
        'interrupted',
      )
      assert.deepEqual(await turns(), {
        turn_count: before.turn_count,
        session_state: 'interrupted',
      })
      const attempt = await fixture.db.pool.query<{ state: string }>(
        'SELECT state FROM processing_attempt WHERE id=$1',
        [row.attempt_id],
      )
      assert.strictEqual(attempt.rows[0].state, 'interrupted')
    })
  })
})
