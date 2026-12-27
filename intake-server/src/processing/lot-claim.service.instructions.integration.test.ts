import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, type TestContext, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { openingText } from '#/agents/session/session-runner.service.ts'
import { transaction } from '#/db/database.ts'
import { decodeSessionInput } from './session-input.ts'
import { claimLotGroups, lotClaimRuns } from './lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { queueLotWork } from './lot-work.service.ts'
import { claimSessionSlot, releaseSessionSlot } from '#/agents/session/slots.service.ts'
import { cancelProcessing, startProcessing } from './jobs/jobs.service.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'
import {
  type Fixture,
  RESEARCH_A,
  RESEARCH_B,
  IMAGES,
  saveInstructions,
  guidanceOf,
  briefEntries,
  THREE_LOTS,
  stageLots,
  researchLots,
} from '#test/support/step-instructions.ts'

useSystemClock()

describe('grouping lots by their step instructions', () => {
  /** A `/4` batch whose three lots were queued and grouped for Research while it was A. */
  async function researchGroupBatch(t: TestContext) {
    return formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      note: THREE_LOTS,
      lotsPerSession: { research: 5, images: 8 },
      beforeExamine: async (fixture) => {
        await saveInstructions(fixture, { research: RESEARCH_A }, 8)
      },
    })
  }

  type StageLot = Awaited<ReturnType<typeof stageLots>>[number]

  /** Queues a lot's Research again, as Match or Start does, under the settings saved now. */
  async function requeueResearch(fixture: Fixture, batchId: string, lot: StageLot) {
    await transaction(fixture.api.pool, (client) =>
      queueLotWork(
        client,
        fixture.config,
        batchId,
        { id: lot.jobId, subject_id: lot.lotId, stage: 'research' },
        { requeue: true },
      ),
    )
  }

  /** The sealed text and brief guidance of every lot one attempt holds. */
  async function groupGuidance(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
      `SELECT i.manifest_bytes, i.manifest_digest FROM processing_attempt_lot m
     JOIN processing_input i ON i.id=m.input_id WHERE m.attempt_id=$1`,
      [attemptId],
    )
    return rows.rows.map((row) => {
      const manifest = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
      return {
        text: manifest.stage_instructions,
        brief: guidanceOf(briefEntries(manifest)).map((entry) =>
          entry.kind === 'step_guidance' ? entry.text : undefined,
        ),
      }
    })
  }

  function byJob(lots: readonly StageLot[], lot: StageLot) {
    return lots.find((item) => item.jobId === lot.jobId)!
  }

  test('lots queued on either side of an edit never share a group; each keeps its own text', async (t) => {
    const { fixture, batchId } = await researchGroupBatch(t)
    const [first, second] = await researchLots(fixture, batchId)
    await requeueResearch(fixture, batchId, first)
    await saveInstructions(fixture, { research: RESEARCH_B }, 8)
    await requeueResearch(fixture, batchId, second)

    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)

    const lots = await researchLots(fixture, batchId)
    const underA = byJob(lots, first)
    const underB = byJob(lots, second)
    assert.ok(underA.attemptId && underB.attemptId)
    assert.notStrictEqual(underA.attemptId, underB.attemptId)
    assert.strictEqual(underA.manifest?.stage_instructions, RESEARCH_A)
    assert.strictEqual(underB.manifest?.stage_instructions, RESEARCH_B)
    // Every lot of each group, and its brief, carries the text that group's lots were queued with.
    assert.deepEqual(await groupGuidance(fixture, underA.attemptId), [
      { text: RESEARCH_A, brief: [RESEARCH_A] },
    ])
    assert.deepEqual(await groupGuidance(fixture, underB.attemptId), [
      { text: RESEARCH_B, brief: [RESEARCH_B] },
    ])
  })

  test('lots queued with the same text group as before, and keep it after a later save', async (t) => {
    const { fixture, batchId } = await researchGroupBatch(t)
    const [first, second] = await researchLots(fixture, batchId)
    await requeueResearch(fixture, batchId, first)
    // A save that leaves Research's text alone: the lots still group, by text, not by revision.
    await saveInstructions(fixture, { research: RESEARCH_A, images: IMAGES }, 8)
    await requeueResearch(fixture, batchId, second)
    await saveInstructions(fixture, { research: RESEARCH_B }, 8)

    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)

    const lots = await researchLots(fixture, batchId)
    const attemptId = byJob(lots, first).attemptId
    assert.ok(attemptId)
    assert.strictEqual(byJob(lots, second).attemptId, attemptId)
    assert.deepEqual(await groupGuidance(fixture, attemptId), [
      { text: RESEARCH_A, brief: [RESEARCH_A] },
      { text: RESEARCH_A, brief: [RESEARCH_A] },
    ])
  })

  test('a lot queued before its text was captured groups only with lots that have none', async (t) => {
    const { fixture, batchId } = await researchGroupBatch(t)
    const [first, second, third] = await researchLots(fixture, batchId)
    for (const lot of [first, second, third]) {
      await requeueResearch(fixture, batchId, lot)
    }
    // Migration 0066 adds the column with no default, so a lot already waiting keeps null.
    const column = await fixture.db.pool.query<{
      column_default: string | null
      is_nullable: string
    }>(
      `SELECT column_default, is_nullable FROM information_schema.columns
     WHERE table_name='processing_job' AND column_name='step_instructions'`,
    )
    assert.deepEqual(column.rows, [{ column_default: null, is_nullable: 'YES' }])
    await fixture.db.pool.query(
      'UPDATE processing_job SET step_instructions=NULL WHERE id = ANY($1::uuid[])',
      [[first.jobId, third.jobId]],
    )

    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)

    const lots = await researchLots(fixture, batchId)
    const retained = byJob(lots, first).attemptId
    assert.ok(retained)
    assert.strictEqual(byJob(lots, third).attemptId, retained)
    assert.notStrictEqual(byJob(lots, second).attemptId, retained)
    // Sealed with no step text, as a retained input is: no field, no brief entry, no opening line.
    assert.deepEqual(await groupGuidance(fixture, retained), [
      { text: undefined, brief: [] },
      { text: undefined, brief: [] },
    ])
    const manifest = byJob(lots, first).manifest!
    assert.strictEqual('stage_instructions' in manifest, false)
    assert.strictEqual(
      openingText(manifest, 0, false, retained).includes('Operator guidance'),
      false,
    )
    assert.deepEqual(await groupGuidance(fixture, byJob(lots, second).attemptId!), [
      { text: RESEARCH_A, brief: [RESEARCH_A] },
    ])
  })

  /** Fails a formed batch's Research group, saves B, and returns the inputs of its automatic retry. */
  async function retryAfterEdit({ fixture, batchId }: Awaited<ReturnType<typeof formedBatch>>) {
    const failed = (await researchLots(fixture, batchId))[0].attemptId!
    assert.ok(
      await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, failed),
      ),
    )
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      failed,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [failed],
    )
    await saveInstructions(fixture, { research: RESEARCH_B }, 8)

    // The first pass requeues the lots; the next claims them once the failed slot is released.
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    await transaction(fixture.runner.pool, (client) => releaseSessionSlot(client, failed))
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)

    const lots = await researchLots(fixture, batchId)
    const retry = lots[0].attemptId!
    assert.notStrictEqual(retry, failed)
    assert.ok(lots.every((lot) => lot.attemptId === retry))
    return groupGuidance(fixture, retry)
  }

  test('a failed group’s automatic retry keeps the text its lots were queued with', async (t) => {
    const retried = await retryAfterEdit(await researchGroupBatch(t))
    assert.deepEqual(
      retried.map((lot) => lot.text),
      [RESEARCH_A, RESEARCH_A, RESEARCH_A],
    )
  })

  test('a failed group queued with no text retries with none after a save', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      note: THREE_LOTS,
      lotsPerSession: { research: 5, images: 8 },
    })
    assert.deepEqual(await retryAfterEdit(batch), [
      { text: undefined, brief: [] },
      { text: undefined, brief: [] },
      { text: undefined, brief: [] },
    ])
  })

  const IMAGES_B = 'Photograph the reel label square on.'

  const RESEARCH_C = 'Prefer the newest datasheet revision.'

  /** A lot job's attempt and revision now, for a command that names them. */
  async function jobNow(fixture: Fixture, jobId: string) {
    const rows = await fixture.db.pool.query<{ attempt_id: string | null; revision: string }>(
      'SELECT current_attempt_id AS attempt_id, revision::text FROM processing_job WHERE id=$1',
      [jobId],
    )
    return rows.rows[0]
  }

  test('Start and Start fresh queue a lot with the text saved when they run, not at claim', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      note: THREE_LOTS,
      lotsPerSession: { research: 5, images: 8 },
      beforeExamine: async (fixture) => {
        await saveInstructions(fixture, { research: RESEARCH_A, images: IMAGES }, 8)
      },
    })
    const { fixture, batchId } = batch
    const [first, second] = await stageLots(fixture, batchId, 'images')
    for (const lot of [first, second]) {
      const now = await jobNow(fixture, lot.jobId)
      await cancelProcessing(fixture.api.pool, fixture.config, batchId, lot.jobId, randomUUID(), {
        expected_revision: now.revision,
        attempt_id: now.attempt_id!,
      })
    }
    const start = async (lotId: string) =>
      startProcessing(fixture.api.pool, fixture.config, batchId, randomUUID(), {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await batch.read()).revision,
        subject_ids: [lotId],
        stages: ['images'],
      })

    // Start queues each lot under the text saved then, on the API role with the settings lock.
    await start(first.lotId)
    await saveInstructions(fixture, { research: RESEARCH_B, images: IMAGES_B }, 8)
    await start(second.lotId)
    // Start fresh moves a claimed Research lot to a new session under the text saved now.
    const research = (await stageLots(fixture, batchId, 'research'))[0]
    const held = await jobNow(fixture, research.jobId)
    await replaceSession(fixture.api.pool, fixture.config, batchId, research.jobId, randomUUID(), {
      attempt_id: held.attempt_id!,
      expected_revision: held.revision,
      expected_capture_revision: (await batch.read()).revision,
    })
    await saveInstructions(fixture, { research: RESEARCH_C, images: IMAGES }, 8)

    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)

    const images = await stageLots(fixture, batchId, 'images')
    const underA = images.find((lot) => lot.jobId === first.jobId)!
    const underB = images.find((lot) => lot.jobId === second.jobId)!
    assert.ok(underA.attemptId && underB.attemptId)
    assert.notStrictEqual(underA.attemptId, underB.attemptId)
    assert.deepEqual(
      [underA.manifest?.stage_instructions, underB.manifest?.stage_instructions],
      [IMAGES, IMAGES_B],
    )
    const restarted = (await stageLots(fixture, batchId, 'research')).find(
      (lot) => lot.jobId === research.jobId,
    )!
    assert.ok(restarted.attemptId && restarted.attemptId !== held.attempt_id)
    assert.strictEqual(restarted.manifest?.stage_instructions, RESEARCH_B)
  })
})
