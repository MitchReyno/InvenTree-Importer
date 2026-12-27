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
import { openingText, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { bothProviders, queueLotAttempt, sealedInput } from '#test/support/agent-settings-batch.ts'

useSystemClock()

describe('what a session is opened with', () => {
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

  test('the style sealed at queue time reaches the opening turn only, outside the instructions', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/3' })
    const root = await mkdtemp(join(tmpdir(), 'description-style-'))
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const capture = await fixture.seedCapture()
      // Examine runs on the default provider, Claude.
      const [lead] = await triggeredLeads(fixture, [capture.batch.id])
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
          'native-agent/3': async (turn: { text: string; instructions: string }) => {
            turns.push({ text: turn.text, instructions: turn.instructions })
            throw new Error('stop after the opening turn')
          },
        },
      }
      await runSessionTurn(deps, lead.attempt, new AbortController().signal)
      assert.strictEqual(turns.length, 1)
      const opening = JSON.parse(turns[0].text) as {
        part_description_style?: string
        instructions: string
      }
      const style = 'Type, key values, package, then variant'
      assert.strictEqual(opening.part_description_style, style)
      assert.match(opening.instructions, /in the pattern part_description_style gives/)
      assert.strictEqual(turns[0].instructions.includes(style), false)
      assert.ok(
        sealedPair(
          turns[0].instructions,
          sessionProfiles['native-agent/3'].instructionDigest,
          stagePacks['native-agent/3']!.examine,
        ),
      )
      // A resumed turn carries only its inbox count.
      const input = await fixture.db.pool.query<{ input_id: string }>(
        'SELECT input_id FROM processing_attempt WHERE id=$1',
        [lead.attempt],
      )
      const manifest = await sealedInput(fixture, input.rows[0].input_id)
      assert.strictEqual(manifest.part_description_style, style)
      const resumed = openingText(manifest, 1, true, lead.attempt)
      assert.strictEqual(resumed.includes(style), false)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a VM web session opens with its sealed web research, outside the instructions', async (t) => {
    // A batch whose lead formed lots and whose Match searches settled, so its lots can run.
    const formed = await formedBatch(t, { profileId: 'shared-vm-agent/4' })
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
      // A turn's instructions are the profile's digest-verified bytes, then its stage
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
      const text = openingText(await sealedInput(fixture, host.inputId), 0, false, host.attemptId)
      assert.notMatch(text, /Public web pages|manufacturer datasheets/)
    } finally {
      await fixture.dispose()
    }
  })
})
