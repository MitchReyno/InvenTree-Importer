import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, type TestContext, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentSettingsUpdateDto,
  BriefEntryDto,
  ProcessingInputV7Dto,
  SessionInputDto,
} from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { openingText, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { assembleBrief } from '#/processing/brief/brief.service.ts'
import { reserveProcessingMedia } from '#/processing/media.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { createSessionAttempt } from '#/processing/sessions/session-attempts.service.ts'
import { briefScope, decodeSessionInput } from '#/processing/session-input.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { queueLotWork } from '#/processing/lot-work.service.ts'
import { claimSessionSlot, releaseSessionSlot } from '#/agents/session/slots.service.ts'
import { cancelProcessing, startProcessing } from '#/processing/jobs/jobs.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'

useSystemClock()

describe('step-instructions', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const RESEARCH_A = 'Open the manufacturer’s own datasheet before any distributor page.'
  const RESEARCH_B = 'Record the datasheet revision and its date.'
  const IMAGES = 'Keep the anti-static bag in the stock photo.'
  const EXAMINE = 'Count reels by their labels, not by eye.'
  const SELECTION = {
    provider: 'claude',
    authentication: 'api_key',
    model: 'claude-sonnet-5-5',
  } as const
  // One code point, two UTF-16 units.
  const ASTRAL = '\u{1F50C}'

  function withInstructions(
    expected_revision: string,
    stage_instructions: AgentSettingsUpdateDto['stage_instructions'],
    session_concurrency = 3,
  ) {
    return {
      ...singleProvider({ expected_revision, selection: SELECTION, session_concurrency }),
      stage_instructions,
    }
  }

  async function currentRevision(fixture: Fixture) {
    return (await readAgentSettings(fixture.api.pool, fixture.config)).revision
  }

  async function saveInstructions(
    fixture: Fixture,
    stageInstructions: AgentSettingsUpdateDto['stage_instructions'],
    sessionConcurrency = 3,
  ) {
    return saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      withInstructions(await currentRevision(fixture), stageInstructions, sessionConcurrency),
    )
  }

  /** Queues one session attempt for a lot at a stage, the way Processing does. */
  async function queueLotAttempt(
    fixture: Fixture,
    capture: Awaited<ReturnType<Fixture['seedCapture']>>,
    lotId: string,
    stage: 'research' | 'images',
  ) {
    return transaction(fixture.api.pool, async (client) => {
      const media = await reserveProcessingMedia(client, fixture.config, capture.batch, [lotId])
      const jobId = randomUUID()
      const attempt = await createSessionAttempt(
        client,
        fixture.config,
        'native-agent/2',
        capture.batch,
        { id: jobId, subject_id: lotId, stage },
        '1',
        media.get(lotId)!,
        null,
      )
      await client.query(
        `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
       VALUES($1,$2,$3,$4,$5,'queued')`,
        [jobId, capture.batch.id, lotId, stage, attempt.attemptId],
      )
      return attempt
    })
  }

  async function inputOf(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{
      id: string
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT i.id,i.manifest_bytes,i.manifest_digest FROM processing_attempt a
     JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
      [attemptId],
    )
    const row = rows.rows[0]
    return {
      id: row.id,
      digest: row.manifest_digest.toString('hex'),
      manifest: decodeSessionInput(row.manifest_bytes, row.manifest_digest),
    }
  }

  async function inboxCount(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ count: string }>(
      'SELECT count(*) FROM agent_session_inbox',
    )
    return Number(rows.rows[0].count)
  }

  function guidanceOf(entries: readonly BriefEntryDto[]) {
    return entries.filter((entry) => entry.kind === 'step_guidance')
  }

  function briefEntries(manifest: SessionInputDto) {
    assert.strictEqual(manifest.schema_version, 'bench-intake-input/7')
    return (manifest as ProcessingInputV7Dto).brief.pages.flatMap((page) => page.entries ?? [])
  }

  test('each step’s instructions save with the revision check, within 1,000 characters', async () => {
    const fixture = await processingFixture()
    try {
      const first = await saveInstructions(fixture, { research: RESEARCH_A, images: IMAGES })
      assert.ok(!('replayed' in first))
      assert.deepEqual(first.stage_instructions, { research: RESEARCH_A, images: IMAGES })
      assert.deepEqual(
        (await readAgentSettings(fixture.api.pool, fixture.config)).stage_instructions,
        {
          research: RESEARCH_A,
          images: IMAGES,
        },
      )
      // 1,000 characters fit, whatever their UTF-16 length.
      const full = await saveInstructions(fixture, { examine: ASTRAL.repeat(1000) })
      assert.ok(!('replayed' in full))
      assert.strictEqual(full.stage_instructions.examine, ASTRAL.repeat(1000))
      const saved = await currentRevision(fixture)
      for (const [refused, code] of [
        [{ research: 'x'.repeat(1001) }, 'invalid_agent_settings'],
        [{ research: `${ASTRAL.repeat(1000)}x` }, 'invalid_agent_settings'],
        [{ research: 'Datasheet\u0000first' }, 'invalid_agent_settings'],
        [{ inventory: 'Count the reels.' }, 'invalid_contract'],
        [{ research: '' }, 'invalid_contract'],
      ] as const) {
        await expect(
          saveAgentSettings(
            fixture.api.pool,
            fixture.config,
            withInstructions(saved, refused as AgentSettingsUpdateDto['stage_instructions']),
          ),
          JSON.stringify(refused).slice(0, 40),
        ).rejects.toMatchObject({ message: code })
      }
      assert.strictEqual(await currentRevision(fixture), saved)
      // An empty box is saved as no key: the step has no instructions.
      const cleared = await saveInstructions(fixture, {})
      assert.ok(!('replayed' in cleared))
      assert.deepEqual(cleared.stage_instructions, {})
    } finally {
      await fixture.dispose()
    }
  })

  test('a step’s attempt seals its own text at queue time, and an edit reaches only later work', async () => {
    const fixture = await processingFixture()
    try {
      await saveInstructions(fixture, { research: RESEARCH_A })
      const capture = await fixture.seedCapture()
      const research = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      const images = await queueLotAttempt(fixture, capture, capture.packetB.id, 'images')
      const before = await inputOf(fixture, research.attemptId)
      assert.strictEqual(before.manifest.stage_instructions, RESEARCH_A)
      assert.strictEqual(
        'stage_instructions' in (await inputOf(fixture, images.attemptId)).manifest,
        false,
      )
      // The profile's instructions and their digest don't change with the operator's text.
      assert.strictEqual(
        before.manifest.instruction_sha256,
        sessionProfiles['native-agent/2'].instructionDigest,
      )
      const inbox = await inboxCount(fixture)

      await saveInstructions(fixture, { research: RESEARCH_B, images: IMAGES })

      const after = await inputOf(fixture, research.attemptId)
      assert.deepEqual([after.id, after.digest], [before.id, before.digest])
      assert.strictEqual(await inboxCount(fixture), inbox)
      // A resumed turn carries only its inbox count, never the text again.
      assert.strictEqual(openingText(after.manifest, 1, true).includes(RESEARCH_A), false)
      // Work queued after the save, in another batch, gets the new text.
      const later = await fixture.seedCapture()
      const next = await queueLotAttempt(fixture, later, later.packetA.id, 'research')
      assert.strictEqual(
        (await inputOf(fixture, next.attemptId)).manifest.stage_instructions,
        RESEARCH_B,
      )
      const laterImages = await queueLotAttempt(fixture, later, later.packetB.id, 'images')
      assert.strictEqual(
        (await inputOf(fixture, laterImages.attemptId)).manifest.stage_instructions,
        IMAGES,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('the Examine lead seals only Examine’s own text; a synthetic lead seals none', async () => {
    const cases = [
      {
        profileId: 'native-agent/2',
        saved: { examine: EXAMINE, research: RESEARCH_A },
        sealed: EXAMINE,
      },
      { profileId: 'native-agent/2', saved: { research: RESEARCH_A }, sealed: undefined },
      { profileId: 'synthetic-session/1', saved: { examine: EXAMINE }, sealed: undefined },
    ] as const
    for (const { profileId, saved, sealed } of cases) {
      const label = `${profileId} ${Object.keys(saved).join('+')}`
      const fixture = await processingFixture({ profileId })
      try {
        await saveInstructions(fixture, saved)
        const capture = await fixture.seedCapture()
        await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 })
        await triggerExamine(fixture.writer.pool, fixture.config, {
          quietMs: 0,
        })
        const lead = await fixture.db.pool.query<{ current_attempt_id: string }>(
          "SELECT current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
          [capture.batch.id],
        )
        const { manifest } = await inputOf(fixture, lead.rows[0].current_attempt_id)
        assert.strictEqual(manifest.stage_instructions, sealed, label)
        const opening = openingText(manifest, 0, false)
        assert.strictEqual(opening.includes(RESEARCH_A), false, label)
        assert.strictEqual(
          opening.includes('Operator guidance for this step'),
          sealed !== undefined,
          label,
        )
      } finally {
        await fixture.dispose()
      }
    }
  })

  test('the opening gives the sealed text after the app’s rules, outside the profile instructions', async () => {
    const fixture = await processingFixture()
    const root = await mkdtemp(join(tmpdir(), 'step-instructions-'))
    try {
      await saveInstructions(fixture, { research: RESEARCH_A })
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      const retained = await queueLotAttempt(fixture, capture, capture.packetB.id, 'images')
      await saveInstructions(fixture, { research: RESEARCH_B })
      const turns: { text: string; instructions: string }[] = []
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'native-agent/2': async (turn: { text: string; instructions: string }) => {
            turns.push({ text: turn.text, instructions: turn.instructions })
            throw new Error('stop after the opening turn')
          },
        },
      }
      await runSessionTurn(deps, attempt.attemptId, new AbortController().signal)
      assert.strictEqual(turns.length, 1)
      const opening = JSON.parse(turns[0].text) as Record<string, unknown> & {
        instructions: string
      }
      assert.strictEqual(opening.stage_instructions, RESEARCH_A)
      // After the app's rules: the last key, and the instructions' last sentence names it.
      assert.strictEqual(Object.keys(opening).at(-1), 'stage_instructions')
      assert.match(
        opening.instructions,
        /Operator guidance for this step: stage_instructions holds the operator’s saved instructions for this step\. Follow them after the rules above; where they conflict, the rules above win\.$/,
      )
      assert.ok(
        opening.instructions.indexOf('Put catalogue values') <
          opening.instructions.indexOf('Operator guidance for this step'),
      )
      assert.strictEqual(turns[0].instructions.includes(RESEARCH_A), false)
      assert.strictEqual(
        createHash('sha256').update(turns[0].instructions, 'utf8').digest('hex'),
        sessionProfiles['native-agent/2'].instructionDigest,
      )
      // An input with no step instructions renders as it did before.
      const plain = JSON.parse(
        openingText((await inputOf(fixture, retained.attemptId)).manifest, 0, false),
      )
      assert.strictEqual('stage_instructions' in plain, false)
      assert.strictEqual(plain.instructions.includes('Operator guidance for this step'), false)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a /7 lead and its lots seal their step’s text in the input and the brief’s human facts', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      beforeExamine: async (fixture) => {
        await saveInstructions(
          fixture,
          { examine: EXAMINE, research: RESEARCH_A, images: IMAGES },
          8,
        )
      },
    })
    const { fixture, leadAttempt } = batch
    const lead = (await inputOf(fixture, leadAttempt)).manifest
    assert.strictEqual(lead.stage_instructions, EXAMINE)
    assert.deepEqual(guidanceOf(briefEntries(lead)), [
      { kind: 'step_guidance', source: 'human', stage: 'examine', text: EXAMINE },
    ])
    const lot = await batch.lot('led 0603 red')
    const successors = await batch.successors(lot.id)
    const expected = { research: RESEARCH_A, images: IMAGES }
    for (const stage of ['research', 'images'] as const) {
      const row = successors.find((item) => item.stage === stage)!
      const manifest = decodeSessionInput(row.input_bytes, row.input_digest)
      assert.strictEqual(manifest.stage_instructions, expected[stage], stage)
      const entries = briefEntries(manifest)
      // First among the operator's facts, and only this step's.
      const human = (manifest as ProcessingInputV7Dto).brief.sections.findIndex(
        (section) => section.name === 'human',
      )
      const before = (manifest as ProcessingInputV7Dto).brief.sections
        .slice(0, human)
        .reduce((sum, section) => sum + section.count, 0)
      assert.deepEqual(entries[before], {
        kind: 'step_guidance',
        source: 'human',
        stage,
        text: expected[stage],
      })
      assert.strictEqual(guidanceOf(entries).length, 1, stage)
      // The stage pack and the profile keep their digests.
      assert.strictEqual(
        (manifest as ProcessingInputV7Dto).stage_instructions_sha256,
        stagePacks['shared-vm-agent/4']![stage],
      )
      assert.strictEqual(
        manifest.instruction_sha256,
        sessionProfiles['shared-vm-agent/4'].instructionDigest,
      )
      const opening = JSON.parse(openingText(manifest, 0, false, row.attempt_id)) as {
        instructions: string
        brief: { entries: BriefEntryDto[] }
      }
      // The rendered opening's brief carries the entry, not only the sealed input.
      assert.deepEqual(guidanceOf(opening.brief.entries), [
        { kind: 'step_guidance', source: 'human', stage, text: expected[stage] },
      ])
      assert.match(
        opening.instructions,
        /Operator guidance for this step: the step_guidance entry in your brief’s human section holds the operator’s saved instructions for this step\. Follow them after the rules above and your stage instructions; where they conflict, those win\.$/,
      )
    }

    // Saved while the Research attempt waits: it keeps A, and its brief's current view says A.
    const research = successors.find((item) => item.stage === 'research')!
    await saveInstructions(fixture, { research: RESEARCH_B }, 8)
    const keptRow = (await batch.successors(lot.id)).find((item) => item.stage === 'research')!
    assert.strictEqual(keptRow.attempt_id, research.attempt_id)
    assert.deepEqual(keptRow.input_digest, research.input_digest)
    const kept = { manifest: decodeSessionInput(keptRow.input_bytes, keptRow.input_digest) }
    assert.strictEqual(kept.manifest.stage_instructions, RESEARCH_A)
    const current = await transaction(fixture.db.pool, async (client) => {
      const snapshot = (await captureInTransaction(client, fixture.config, batch.batchId)).snapshot
      return assembleBrief(client, fixture.config, snapshot, briefScope(kept.manifest))
    })
    assert.deepEqual(guidanceOf(current.entries), [
      { kind: 'step_guidance', source: 'human', stage: 'research', text: RESEARCH_A },
    ])
  })

  test('a /7 attempt with no step instructions has no guidance entry or line', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, profileId: 'shared-vm-agent/4' })
    const lead = (await inputOf(batch.fixture, batch.leadAttempt)).manifest
    assert.strictEqual('stage_instructions' in lead, false)
    assert.deepEqual(guidanceOf(briefEntries(lead)), [])
    const opening = openingText(lead, 0, false, batch.leadAttempt)
    assert.strictEqual(opening.includes('Operator guidance for this step'), false)
  })

  const THREE_LOTS = '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel'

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

  /** Each lot job of a stage with the attempt holding it and the input it sealed there. */
  async function stageLots(fixture: Fixture, batchId: string, stage: 'research' | 'images') {
    const rows = await fixture.db.pool.query<{
      job_id: string
      lot_id: string
      attempt_id: string | null
      manifest_bytes: Buffer | null
      manifest_digest: Buffer | null
    }>(
      `SELECT j.id AS job_id, j.subject_id AS lot_id, j.current_attempt_id AS attempt_id,
       i.manifest_bytes, i.manifest_digest
     FROM processing_job j
     LEFT JOIN processing_attempt_lot m ON m.attempt_id=j.current_attempt_id AND m.job_id=j.id
     LEFT JOIN processing_input i ON i.id=m.input_id
     WHERE j.batch_id=$1 AND j.stage=$2 ORDER BY j.id`,
      [batchId, stage],
    )
    return rows.rows.map((row) => {
      const manifest =
        row.manifest_bytes && row.manifest_digest
          ? decodeSessionInput(row.manifest_bytes, row.manifest_digest)
          : undefined
      return { jobId: row.job_id, lotId: row.lot_id, attemptId: row.attempt_id, manifest }
    })
  }

  type StageLot = Awaited<ReturnType<typeof stageLots>>[number]

  async function researchLots(fixture: Fixture, batchId: string) {
    return stageLots(fixture, batchId, 'research')
  }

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

  test('lots Match queued before an edit open their group session with the text they were queued with', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      note: THREE_LOTS,
      lotsPerSession: { research: 5, images: 8 },
      beforeExamine: async (fixture) => {
        await saveInstructions(fixture, { research: RESEARCH_A }, 8)
      },
      // Paused, so Match queues the lots on the API role and no claim takes them yet.
      beforeMatch: async (fixture, batchId) => {
        await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
      },
    })
    const { fixture, batchId } = batch
    const queued = await researchLots(fixture, batchId)
    assert.strictEqual(queued.length, 3)
    assert.ok(queued.every((lot) => lot.attemptId === null))
    await saveInstructions(fixture, { research: RESEARCH_B }, 8)
    await setBatchPause(fixture.api.pool, fixture.config, batchId, false)

    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)

    const lots = await researchLots(fixture, batchId)
    const attemptId = lots[0].attemptId!
    assert.ok(lots.every((lot) => lot.attemptId === attemptId))
    const openings: string[] = []
    const deps = {
      ...batch.deps,
      drivers: {
        'shared-vm-agent/4': async (turn: { text: string }) => {
          openings.push(turn.text)
          throw new Error('stop after the opening turn')
        },
      },
    }
    await runSessionTurn(deps, attemptId, new AbortController().signal)
    assert.strictEqual(openings.length, 1)
    const opening = JSON.parse(openings[0]) as { lots: string[]; instructions: string }
    assert.strictEqual(opening.lots.length, 3)
    assert.ok(openings[0].includes(JSON.stringify(RESEARCH_A)))
    assert.strictEqual(openings[0].includes(RESEARCH_B), false)
    assert.match(opening.instructions, /the step_guidance entry in your brief’s human section/)
  })
})
