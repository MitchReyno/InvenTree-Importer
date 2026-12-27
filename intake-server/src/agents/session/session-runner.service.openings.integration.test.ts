import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processingFixture } from '#test/support/processing.ts'
import { triggeredLeads } from '#test/support/sessions.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'
import { openingText, runSessionTurn } from './session-runner.service.ts'
import { bothProviders, queueLotAttempt, sealedInput } from '#test/support/agent-settings-batch.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import {
  RESEARCH_A,
  RESEARCH_B,
  saveInstructions,
  inputOf,
  THREE_LOTS,
  researchLots,
} from '#test/support/step-instructions.ts'
import { successorOf } from '#test/support/stage-briefs.ts'
import { attemptInput } from '#test/support/stage-profile.ts'

useSystemClock()

describe('what a session is opened with', () => {
  test('the style sealed at queue time reaches the opening turn only, outside the instructions', async () => {
    const fixture = await processingFixture()
    const root = await mkdtemp(join(tmpdir(), 'description-style-'))
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const capture = await fixture.seedCapture()
      // Images runs on the default provider, Claude.
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'images')
      // Saved while the attempt waits for a slot: it keeps the style it was queued with.
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        part_description_style: 'Something else entirely',
      })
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
      const opening = JSON.parse(turns[0].text) as {
        part_description_style?: string
        instructions: string
      }
      const style = 'Type, key values, package, then variant'
      assert.strictEqual(opening.part_description_style, style)
      assert.match(opening.instructions, /in the pattern part_description_style gives/)
      assert.strictEqual(turns[0].instructions.includes(style), false)
      assert.strictEqual(
        createHash('sha256').update(turns[0].instructions, 'utf8').digest('hex'),
        sessionProfiles['native-agent/2'].instructionDigest,
      )
      // A resumed turn carries only its inbox count.
      const resumed = openingText(await sealedInput(fixture, attempt.inputId), 1, true)
      assert.strictEqual(resumed.includes(style), false)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  /** Whether `text` is the bytes of the first digest followed by a blank line and the second's. */
  function sealedPair(text: string, first: string, second: string) {
    const digest = (part: string) => createHash('sha256').update(part, 'utf8').digest('hex')
    for (let at = text.indexOf('\n\n'); at !== -1; at = text.indexOf('\n\n', at + 1)) {
      if (digest(text.slice(0, at)) === first && digest(text.slice(at + 2)) === second) {
        return true
      }
    }
    return false
  }

  test('a VM web session opens with its sealed web research, outside the instructions', async (t) => {
    // A `/4` batch whose lead formed lots and whose Match searches settled, so its lots can run.
    const formed = await formedBatch(t, { stageInputs: true, profileId: 'shared-vm-agent/4' })
    const { fixture, batchId } = formed
    const turns: { text: string; instructions: string }[] = []
    const deps = {
      ...formed.deps,
      drivers: {
        'shared-vm-agent/4': async (turn: { text: string; instructions: string }) => {
          turns.push({ text: turn.text, instructions: turn.instructions })
          throw new Error('stop after the opening turn')
        },
      },
    }
    type Web = { public_pages: boolean; prefer_datasheets: boolean }
    const saveWeb = async (web: Web) => {
      const revision = (await readAgentSettings(fixture.api.pool, fixture.config)).revision
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders(revision),
        // Room to start at once beside the formed batch's other queued lot sessions.
        session_concurrency: 8,
        web,
      })
    }
    // A lot's stage started again through the Start route, then claimed, which seals its input
    // with the settings saved now and the lot's settled Match outcome.
    const startedLot = async (stage: 'research' | 'images') => {
      const lot = await formed.lot('led 0603 red')
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await formed.read()).revision,
        subject_ids: [lot.id],
        stages: [stage],
      })
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const [attempt] = await receiptAttempts(fixture, started.value)
      return attempt
    }
    // A new batch's Examine lead, sealed by the Examine trigger.
    const lead = async () => {
      const capture = await fixture.seedCapture()
      const [examine] = await triggeredLeads(fixture, [capture.batch.id])
      return examine.attempt
    }
    const opening = async (web: Web, stage: 'research' | 'images' | 'examine') => {
      await saveWeb(web)
      const attempt = stage === 'examine' ? await lead() : await startedLot(stage)
      // The opposite values saved while it waits for a slot never reach its opening message.
      await saveWeb({ public_pages: !web.public_pages, prefer_datasheets: !web.prefer_datasheets })
      const opened = turns.length
      const result = await runSessionTurn(deps, attempt, new AbortController().signal)
      assert.strictEqual(turns.length, opened + 1, `${stage} did not open: ${String(result)}`)
      const turn = turns.at(-1)!
      // A `/7` turn's instructions are the profile's digest-verified bytes, then its stage
      // pack's, for a lot group as for a lead (session-runner.service.ts, `runSessionTurn`).
      assert.ok(
        sealedPair(
          turn.instructions,
          sessionProfiles['shared-vm-agent/4'].instructionDigest,
          stagePacks['shared-vm-agent/4']![stage],
        ),
        stage,
      )
      assert.notMatch(turn.instructions, /Public web pages are|Prefer manufacturer datasheets/)
      return (JSON.parse(turn.text) as { instructions: string }).instructions
    }
    // Mixed pairs, so each line follows its own setting.
    const pagesOnly = await opening({ public_pages: true, prefer_datasheets: false }, 'research')
    assert.match(pagesOnly, /Public web pages are allowed/)
    assert.notMatch(pagesOnly, /Prefer manufacturer datasheets/)
    const datasheetsOnly = await opening({ public_pages: false, prefer_datasheets: true }, 'images')
    assert.match(datasheetsOnly, /Public web pages are not available/)
    assert.match(datasheetsOnly, /rely on search results and the staged evidence/)
    assert.match(datasheetsOnly, /Prefer manufacturer datasheets over distributor pages/)
    // The batch's lead opens with its own sealed web research as well.
    const leadOpening = await opening({ public_pages: true, prefer_datasheets: false }, 'examine')
    assert.match(leadOpening, /Public web pages are allowed/)
    assert.notMatch(leadOpening, /Prefer manufacturer datasheets/)
    assert.strictEqual(turns.length, 3)
  })

  test('a session without VM tools opens with no web research lines', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        web: { public_pages: true, prefer_datasheets: true },
      })
      const capture = await fixture.seedCapture()
      const host = await queueLotAttempt(fixture, capture, capture.packetB.id, 'research')
      const text = openingText(await sealedInput(fixture, host.inputId), 0, false)
      assert.notMatch(text, /Public web pages|manufacturer datasheets/)
    } finally {
      await fixture.dispose()
    }
  })

  describe('the step instructions a session opens with', () => {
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

  describe('what a stage profile leaves to its packs', () => {
    test('a /4 opening leaves the sealed rules to its packs; synthetic /7 keeps them', async (t) => {
      const stage = await formedBatch(t, { stageInputs: true, profileId: 'shared-vm-agent/4' })
      const synthetic = await formedBatch(t, { stageInputs: true })
      const sealedRules = [
        'You are this batch’s Examine lead session',
        'Ask the operator one question.',
        'Put catalogue values in the proposal’s catalogue block',
      ]
      const kept = [
        'Your brief is in brief',
        'Check read_inbox whenever pending_inbox is above zero',
      ]
      const stageLead = (await attemptInput(stage.fixture, stage.leadAttempt)).manifest
      const stageOpening = openingText(stageLead, 0, false, stage.leadAttempt)
      for (const rule of sealedRules) {
        assert.strictEqual(stageOpening.includes(rule), false, rule)
      }
      for (const line of kept) {
        assert.ok(stageOpening.includes(line), line)
      }
      // No /4 opening names a publishing tool: the Images pack publishes with propose_images.
      for (const stageName of ['research', 'images'] as const) {
        const { row } = await successorOf(stage, 'led 0603 red', stageName)
        const lot = (await attemptInput(stage.fixture, row.attempt_id)).manifest
        const opening = openingText(lot, 0, false, row.attempt_id)
        assert.strictEqual(opening.includes('publish proposals with propose'), false, stageName)
        assert.ok(opening.includes('Your brief is in brief'), stageName)
      }
      const syntheticLead = (await attemptInput(synthetic.fixture, synthetic.leadAttempt)).manifest
      const syntheticOpening = openingText(syntheticLead, 0, false, synthetic.leadAttempt)
      for (const rule of [...sealedRules, ...kept]) {
        assert.ok(syntheticOpening.includes(rule), rule)
      }
    })
  })
})
