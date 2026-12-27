import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { recording, stageInput, successorOf } from '#test/support/stage-briefs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { schemas, SourceKind } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { sha256Hex, testCleanup } from '@invimport/test-kit'
import { formedBatch, photoWithNote, type Fixture } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { triggerExamine } from './examine-trigger.service.ts'
import { prepareSessionAttempt } from './sessions/session-attempts.service.ts'
import { lockBatchMediaInputs } from '#/media/locked-inputs.service.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { sessionProfiles } from './sessions/session-policy.ts'
import { expectedToolProfile, stagePacks } from './stage-policy.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import {
  STAGE_ONLY_PROFILES,
  EXAMINE_GUIDE,
  attemptInput,
  guideRows,
} from '#test/support/stage-profile.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { stageJob } from '#test/support/stage-outputs.ts'
import { HOST_DROPPED_SECTIONS, HOST_TEXT_EDITS } from '#test/fixtures/host-stage-texts.ts'

useSystemClock()
const HOST = 'native-agent/3'

const VM = 'shared-vm-agent/4'

const IN_STEP =
  'A migration that changes shared-vm-agent/4’s packs or guides adds the matching native-agent/3 rows; update tests/fixtures/host-stage-texts.ts with them.'

interface StageText {
  key: string
  title: string | null
  text: string
}

/** A profile's base instructions, packs and guide sections, each stage's sections in order. */
async function stageTexts(fixture: Fixture, profileId: string) {
  const rows = await fixture.db.pool.query<StageText>(
    `SELECT key, title, convert_from(bytes,'UTF8') AS text FROM (
       SELECT 'base' AS key, NULL AS title, instruction_bytes AS bytes, '' AS stage, 0 AS position
         FROM processing_profile WHERE id=$1
       UNION ALL
       SELECT 'pack/'||stage, NULL, instruction_bytes, stage, 0
         FROM processing_stage_instructions WHERE profile_id=$1
       UNION ALL
       SELECT 'guide/'||stage||'/'||section, title, text_bytes, stage, position
         FROM processing_stage_guide WHERE profile_id=$1
     ) texts ORDER BY stage, position, key`,
    [profileId],
  )
  return rows.rows
}

function hostText({ key, text }: StageText) {
  return HOST_TEXT_EDITS.filter((edit) => edit.text === key).reduce((edited, edit) => {
    assert.strictEqual(edited.split(edit.find).length, 2, `${key}: "${edit.find}". ${IN_STEP}`)
    return edited.replace(edit.find, () => edit.replace)
  }, text)
}

describe('the VM stage profile', () => {
  const RESEARCH_GUIDE = [
    'modes',
    'nsn-and-data-books',
    'datasheets',
    'identity-and-specifications',
    'naming-and-notes',
    'vocabulary-and-gaps',
    'logos',
    'logo-look-alikes',
    'same-part',
  ]

  const IMAGES_GUIDE = [
    'what-to-crop',
    'bounds',
    'framing',
    'upright-and-straighten',
    'light',
    'review',
  ]

  /** About 1.8 KB, as Mitch asked; the guard leaves room for a few characters of drift. */
  const GUIDE_SECTION_MAX_BYTES = 1900

  async function profileText(fixture: Fixture, profileId: string) {
    const rows = await fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_profile WHERE id=$1",
      [profileId],
    )
    return rows.rows[0].text
  }

  async function packText(fixture: Fixture, profileId: string, stage: string) {
    const rows = await fixture.db.pool.query<{ text: string }>(
      `SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_stage_instructions
     WHERE profile_id=$1 AND stage=$2`,
      [profileId, stage],
    )
    return rows.rows[0].text
  }

  test('the /4 profile row, its stage packs and guides match the policy and are immutable', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
    testCleanup(t).after(() => fixture.dispose())
    const profile = await fixture.db.pool.query<{
      handler_version: string
      tool_profile_version: string
      qualification: string
      instruction_bytes: Buffer
      instruction_digest: Buffer
    }>("SELECT * FROM processing_profile WHERE id='shared-vm-agent/4'")
    const row = profile.rows[0]
    assert.strictEqual(row.handler_version, 'processing/5')
    assert.strictEqual(row.tool_profile_version, 'native-session-stage-tools/1')
    assert.strictEqual(row.qualification, 'native_unverified')
    const policy = sessionProfiles['shared-vm-agent/4']
    assert.strictEqual(policy.instructionVersion, 'shared-vm-agent/4')
    assert.strictEqual(policy.toolProfileVersion, 'native-session-stage-tools/1')
    assert.strictEqual(row.instruction_digest.toString('hex'), policy.instructionDigest)
    assert.strictEqual(sha256Hex(row.instruction_bytes), policy.instructionDigest)
    const base = row.instruction_bytes.toString('utf8')
    assert.match(base, /Weigh facts in this order/)
    assert.match(base, /Attach pictures in figures only when seeing the item helps/)

    for (const stage of ['examine', 'research', 'images'] as const) {
      const packs = await fixture.db.pool.query<{ digest: string }>(
        `SELECT encode(instruction_digest,'hex') AS digest FROM processing_stage_instructions
       WHERE profile_id='shared-vm-agent/4' AND stage=$1`,
        [stage],
      )
      assert.strictEqual(packs.rows[0].digest, stagePacks['shared-vm-agent/4']![stage])
    }
    const examinePack = await packText(fixture, 'shared-vm-agent/4', 'examine')
    const researchPack = await packText(fixture, 'shared-vm-agent/4', 'research')
    assert.match(examinePack, /examine-identity\/2/)
    assert.match(examinePack, /examine-facts\/1/)
    // Every low or undetermined field carries question material; the lead doesn't wait for answers.
    assert.match(examinePack, /Give question material with every field you mark low/)
    assert.match(examinePack, /Don't wait for answers/)
    for (const pack of [examinePack, researchPack]) {
      assert.match(pack, /high when .*, medium when .*, low when /)
      assert.notMatch(pack, /agreement|examine-identity\/1/)
    }
    assert.match(researchPack, /A value may cite a page listed there/)
    // Research is offered every source kind, and each pack writes a whole reference with every field.
    for (const kind of SourceKind.anyOf.map((item) => item.const)) {
      assert.include(researchPack, kind)
    }
    const whole = schemas.ProcessingReliance.properties.sources.items.anyOf
      .filter((source) => source.properties.kind.const !== 'observation_set')
      .map((source) => {
        const { kind, ...fields } = source.properties
        return [kind.const, `{${[`kind: "${kind.const}"`, ...Object.keys(fields)].join(', ')}}`]
      })
    for (const [kind, form] of whole) {
      assert.include(researchPack, form)
      if (kind !== 'proposal') {
        assert.include(examinePack, form)
      }
    }
    assert.match(
      await packText(fixture, 'shared-vm-agent/4', 'examine'),
      /Use web search only to read an unfamiliar logo or marking/,
    )
    assert.match(await packText(fixture, 'shared-vm-agent/4', 'research'), /research-identity\/1/)
    assert.match(await packText(fixture, 'shared-vm-agent/4', 'images'), /propose_images/)

    // Every stage is told how to hold a lot's approval and where to find the flags it can withdraw.
    for (const [stage, read] of [
      ['examine', 'read_batch'],
      ['research', 'read_lot'],
      ['images', 'read_lot'],
    ] as const) {
      const pack = await packText(fixture, 'shared-vm-agent/4', stage)
      const told = /\n\nTelling the operator\n([^]*?)\n\nGuides: /.exec(pack)?.[1] ?? ''
      assert.include(told, 'ask with blocks_approval: true', stage)
      assert.include(told, 'kind: "problem"', stage)
      assert.include(told, 'kind: "suggestion"', stage)
      assert.match(told, new RegExp(`${read}[^\n]*open_flags[^\n]*withdraw`), stage)
      // Nothing it can't receive yet.
      assert.notMatch(pack, /\boverride\b|relies_on\.values/, stage)
    }

    // Each stage's guide holds its sections in order, each within its size.
    const guides = {
      examine: await guideRows(fixture, 'shared-vm-agent/4', 'examine'),
      research: await guideRows(fixture, 'shared-vm-agent/4', 'research'),
      images: await guideRows(fixture, 'shared-vm-agent/4', 'images'),
    }
    assert.deepEqual(
      guides.examine.map((item) => item.section),
      EXAMINE_GUIDE,
    )
    assert.deepEqual(
      guides.research.map((item) => item.section),
      RESEARCH_GUIDE,
    )
    assert.deepEqual(
      guides.images.map((item) => item.section),
      IMAGES_GUIDE,
    )
    for (const item of [...guides.examine, ...guides.research, ...guides.images]) {
      assert.ok(item.bytes <= GUIDE_SECTION_MAX_BYTES, `${item.section} is ${item.bytes} bytes`)
    }
    // The sections both stages read are the same text.
    for (const section of ['logos', 'logo-look-alikes', 'same-part']) {
      assert.strictEqual(
        guides.examine.find((item) => item.section === section)!.text,
        guides.research.find((item) => item.section === section)!.text,
      )
    }
    // Every guide section a pack names exists in that stage's guide.
    for (const stage of ['examine', 'research', 'images'] as const) {
      const named = /Guides: ([a-z, -]+)\./.exec(
        await packText(fixture, 'shared-vm-agent/4', stage),
      )!
      assert.deepEqual(
        named[1].split(', '),
        guides[stage].map((item) => item.section),
      )
    }

    await expect(
      fixture.db.pool.query(
        "UPDATE processing_stage_guide SET title='Changed' WHERE profile_id='shared-vm-agent/4'",
      ),
    ).rejects.toThrow()
    await expect(
      fixture.db.pool.query(
        "DELETE FROM processing_stage_instructions WHERE profile_id='shared-vm-agent/4'",
      ),
    ).rejects.toThrow()
  })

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

  test('the VM stage profile seals /7 independently of the synthetic route and refuses a /6 attempt', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
    testCleanup(t).after(() => fixture.dispose())
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
      }),
    )
    const capture = await fixture.seedCapture()
    await photoWithNote(fixture, capture.batch.id, 'Tray', 'LED 0603 red')
    const jobs = async () =>
      (
        await fixture.db.pool.query('SELECT 1 FROM processing_job WHERE batch_id=$1', [
          capture.batch.id,
        ])
      ).rowCount
    await expect(
      transaction(fixture.writer.pool, async (client) => {
        const snapshot = (await captureInTransaction(client, fixture.config, capture.batch.id))
          .snapshot
        const media = await lockBatchMediaInputs(client, fixture.config, capture.batch.id)
        return prepareSessionAttempt(
          client,
          fixture.config,
          'shared-vm-agent/4',
          snapshot,
          { id: randomUUID(), subject_id: null, stage: 'examine' },
          media,
        )
      }),
    ).rejects.toThrow(/unsupported_processing_profile/)
    assert.strictEqual(fixture.config.syntheticRoute, 'bridge')
    const created = await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    assert.strictEqual(created.created.length, 1)
    assert.strictEqual(await jobs(), 1)
  })

  describe('the host stage profile', () => {
    test('the host texts are the VM stage profile’s with the listed edits, and match the policy', async (t) => {
      const fixture = await processingFixture({ profileId: HOST })
      testCleanup(t).after(() => fixture.dispose())
      const vm = await stageTexts(fixture, VM)
      const host = await stageTexts(fixture, HOST)

      const known = new Set(vm.map((item) => item.key))
      for (const key of [...HOST_DROPPED_SECTIONS, ...HOST_TEXT_EDITS.map((edit) => edit.text)]) {
        assert.ok(known.has(key), `${key} is not one of ${VM}’s texts. ${IN_STEP}`)
      }
      const expected = vm
        .filter((item) => !HOST_DROPPED_SECTIONS.includes(item.key))
        .map((item) => ({ ...item, text: hostText(item) }))
      assert.deepEqual(host, expected, IN_STEP)

      for (const { key, title, text } of host) {
        assert.notMatch(
          `${title}\n${text}`,
          /WebFetch|curl|web search|guest|web page|https?:|nsn-and-data-books/i,
          `${key}. ${IN_STEP}`,
        )
      }

      const text = (key: string) => host.find((item) => item.key === key)!.text
      assert.strictEqual(sha256Hex(text('base')), sessionProfiles[HOST].instructionDigest)
      for (const stage of ['examine', 'research', 'images'] as const) {
        const pack = text(`pack/${stage}`)
        assert.strictEqual(sha256Hex(pack), stagePacks[HOST]![stage], `${stage}. ${IN_STEP}`)
        const named = /Guides: ([a-z, -]+)\./.exec(pack)!
        assert.deepEqual(
          named[1].split(', ').map((section) => `guide/${stage}/${section}`),
          host.filter((item) => item.key.startsWith(`guide/${stage}/`)).map((item) => item.key),
        )
      }
    })

    test('each stage’s host guide is served, without the web-only section', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true, profileId: HOST })
      const research = await stageJob(batch, 'led 0603 red', 'research')
      const images = await stageJob(batch, 'led 0603 red', 'images')
      await withClients(async (open) => {
        for (const attemptId of [batch.leadAttempt, research.attemptId, images.attemptId]) {
          const client = await open(batch.deps.toolUrl, await running(batch.fixture, attemptId))
          const listed = await call(client, 'read_guide', {})
          assert.strictEqual(listed.ok, true, JSON.stringify(listed))
          assert.ok(!listed.sections!.some((item) => item.section === 'nsn-and-data-books'))
        }
      })
    })
  })
})
