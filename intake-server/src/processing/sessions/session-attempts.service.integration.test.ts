import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  readAgentSettings,
  saveAgentSettings,
  unsavedAgentSettings,
} from '#/agents/settings.service.ts'
import { decodeSessionInput, briefScope } from '#/processing/session-input.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { sealed } from '#/processing/model.ts'
import { bothProviders, queueLotAttempt, sealedInput } from '#test/support/agent-settings-batch.ts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionHistoryDto, BriefEntryDto, ProcessingInputV7Dto } from '@invimport/contracts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import {
  runSessionTurn,
  syntheticSessionDriver,
  openingText,
} from '#/agents/session/session-runner.service.ts'
import { withEfforts, withoutEfforts } from '#test/support/agent-effort.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { assembleBrief } from '#/processing/brief/brief.service.ts'
import { sessionProfiles } from './session-policy.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'
import {
  type Fixture,
  RESEARCH_A,
  RESEARCH_B,
  IMAGES,
  saveInstructions,
  inputOf,
  guidanceOf,
  briefEntries,
} from '#test/support/step-instructions.ts'

useSystemClock()

describe('what a queued attempt seals', () => {
  test('each step seals its own provider, sign-in and model, and the style, at queue time', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const capture = await fixture.seedCapture()
      const research = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      const images = await queueLotAttempt(fixture, capture, capture.packetB.id, 'images')
      // A save while both wait for a slot changes neither.
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        part_description_style: 'Something else entirely',
      })
      const researchInput = await sealedInput(fixture, research.inputId)
      const imagesInput = await sealedInput(fixture, images.inputId)
      assert.deepEqual(researchInput.agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.deepEqual(imagesInput.agent, {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
      assert.strictEqual(researchInput.settings_revision, '1')
      assert.strictEqual(imagesInput.settings_revision, '1')
      assert.strictEqual(
        researchInput.part_description_style,
        'Type, key values, package, then variant',
      )
      assert.strictEqual(
        imagesInput.part_description_style,
        'Type, key values, package, then variant',
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('with no style saved, the sealed input carries none', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
        }),
      )
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      assert.strictEqual(
        'part_description_style' in (await sealedInput(fixture, attempt.inputId)),
        false,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('the Examine lead session uses the examine step choice', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        stage_selections: { examine: { provider: 'codex', model: 'gpt-6-astra' } },
      })
      const capture = await fixture.seedCapture()
      await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 })
      await triggerExamine(fixture.writer.pool, fixture.config, {
        quietMs: 0,
      })
      const lead = await fixture.db.pool.query<{ input_id: string }>(
        `SELECT a.input_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
       WHERE j.batch_id=$1 AND j.stage='examine'`,
        [capture.batch.id],
      )
      assert.strictEqual(lead.rows.length, 1)
      assert.deepEqual((await sealedInput(fixture, lead.rows[0].input_id)).agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-astra',
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('an attempt given a settings read seals that read, not a later save', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const read = await readAgentSettings(fixture.api.pool, fixture.config)
      // Saved after the read: Research back on the default provider, no style.
      const { revision } = unsavedAgentSettings()
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        stage_selections: {},
        part_description_style: '',
      })
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research', read)
      const input = await sealedInput(fixture, attempt.inputId)
      assert.strictEqual(revision, '0')
      assert.strictEqual(input.settings_revision, '1')
      assert.deepEqual(input.agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.strictEqual(input.part_description_style, 'Type, key values, package, then variant')
    } finally {
      await fixture.dispose()
    }
  })

  test('a VM web attempt seals the saved web research at queue time; other profiles seal it off', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        web: { public_pages: true, prefer_datasheets: true },
      })
      const capture = await fixture.seedCapture()
      const web = await queueLotAttempt(
        fixture,
        capture,
        capture.packetA.id,
        'research',
        undefined,
        'shared-vm-agent/4',
      )
      const host = await queueLotAttempt(fixture, capture, capture.packetB.id, 'research')
      // The other VM profile has no web access, so it seals both off too.
      const vmTools = await queueLotAttempt(
        fixture,
        capture,
        capture.packetB.id,
        'images',
        undefined,
        'shared-vm-agent/1',
      )
      // Turned off while the attempt waits for a slot: it keeps what it was queued with.
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        web: { public_pages: false, prefer_datasheets: false },
      })
      const sealedWeb = await sealedInput(fixture, web.inputId)
      assert.deepEqual(sealedWeb.web, { public_pages: true, prefer_datasheets: true })
      assert.strictEqual(sealedWeb.settings_revision, '1')
      // An input without its web settings is refused; none reads as both off.
      const { web: _web, ...withoutWeb } = sealedWeb
      const unsealed = sealed(withoutWeb)
      assert.throws(() => decodeSessionInput(unsealed.bytes, unsealed.digest), /^invalid_contract$/)
      assert.deepEqual((await sealedInput(fixture, host.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
      assert.deepEqual((await sealedInput(fixture, vmTools.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
      // Queued after the save, it runs without public pages.
      const later = await queueLotAttempt(
        fixture,
        capture,
        capture.packetA.id,
        'images',
        undefined,
        'shared-vm-agent/4',
      )
      assert.deepEqual((await sealedInput(fixture, later.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
    } finally {
      await fixture.dispose()
    }
  })

  describe('the effort an attempt seals', () => {
    test('an attempt seals the effort saved when it was queued, paired with its model', async () => {
      const fixture = await processingFixture()
      try {
        await saveAgentSettings(fixture.api.pool, fixture.config, withoutEfforts('0'))
        const capture = await fixture.seedCapture()
        const before = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
        await saveAgentSettings(fixture.api.pool, fixture.config, withEfforts('1'))
        const research = await queueLotAttempt(fixture, capture, capture.packetB.id, 'research')
        const images = await queueLotAttempt(fixture, capture, capture.packetB.id, 'images')
        assert.deepEqual((await sealedInput(fixture, before.inputId)).agent, {
          provider: 'codex',
          authentication: 'api_key',
          model: 'gpt-6-luna',
        })
        assert.deepEqual((await sealedInput(fixture, research.inputId)).agent, {
          provider: 'codex',
          authentication: 'api_key',
          model: 'gpt-6-luna',
          effort: 'max',
        })
        // Images is on Default: the default provider's model with that provider's effort.
        assert.deepEqual((await sealedInput(fixture, images.inputId)).agent, {
          provider: 'claude',
          authentication: 'subscription',
          model: 'claude-opus-5-5',
          effort: 'high',
        })
        // A later save leaves both sealed attempts as they were.
        await saveAgentSettings(fixture.api.pool, fixture.config, withoutEfforts('2'))
        assert.strictEqual((await sealedInput(fixture, research.inputId)).agent?.effort, 'max')
      } finally {
        await fixture.dispose()
      }
    })

    function teardown(t: TestHooks) {
      const steps: (() => Promise<unknown>)[] = []
      testCleanup(t).after(async () => {
        const failures: unknown[] = []
        for (const step of steps.reverse()) {
          try {
            await step()
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length) {
          throw new AggregateError(failures, 'teardown_failed')
        }
      })
      return (step: () => Promise<unknown>) => {
        steps.push(step)
      }
    }

    test('a synthetic attempt queued under saved efforts seals no selection, runs, and records no effort', async (t) => {
      const release = teardown(t)
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      release(() => fixture.dispose())
      const stateRoot = await mkdtemp(join(tmpdir(), 'agent-effort-'))
      release(() => rm(stateRoot, { recursive: true, force: true }))
      const server = await startSessionToolServer({
        pool: fixture.runner.pool,
        config: fixture.config,
        statusIntervalMs: 0,
      })
      release(() => server.close())
      await saveAgentSettings(fixture.api.pool, fixture.config, withEfforts('0'))
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(
        fixture,
        capture,
        capture.packetA.id,
        'research',
        undefined,
        'synthetic-session/1',
      )
      assert.strictEqual((await sealedInput(fixture, attempt.inputId)).agent, null)
      const outcome = await runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
          toolUrl: server.url,
          drivers: { 'synthetic-session/1': syntheticSessionDriver },
        },
        attempt.attemptId,
        AbortSignal.timeout(30_000),
      )
      assert.notStrictEqual(outcome, 'failed')
      const row = await fixture.db.pool.query<{ sent_effort: string | null; actual_model: string }>(
        'SELECT sent_effort,actual_model FROM agent_session WHERE attempt_id=$1',
        [attempt.attemptId],
      )
      assert.deepEqual(row.rows[0], { sent_effort: null, actual_model: 'synthetic' })
      const job = await fixture.db.pool.query<{ job_id: string }>(
        'SELECT job_id FROM processing_attempt WHERE id=$1',
        [attempt.attemptId],
      )
      const history = (
        await fixture.http(`/batches/${capture.batch.id}/processing/${job.rows[0].job_id}/history`)
      ).value as SessionHistoryDto
      const read = history.session.attempts.find((item) => item.id === attempt.attemptId)
      assert.strictEqual(read?.selection, null)
      assert.strictEqual(read && 'sent_effort' in read, false)
    })
  })

  describe('the step instructions an attempt seals', () => {
    const EXAMINE = 'Count reels by their labels, not by eye.'

    async function inboxCount(fixture: Fixture) {
      const rows = await fixture.db.pool.query<{ count: string }>(
        'SELECT count(*) FROM agent_session_inbox',
      )
      return Number(rows.rows[0].count)
    }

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
        const snapshot = (await captureInTransaction(client, fixture.config, batch.batchId))
          .snapshot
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
  })
})
