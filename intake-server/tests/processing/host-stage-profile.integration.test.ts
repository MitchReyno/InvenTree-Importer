import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { sha256Hex, testCleanup } from '@invimport/test-kit'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { labelledLot } from '#test/support/host-releases.ts'
import { linkToLot, patternedPage, seedPages } from '#test/support/question-figures.ts'
import { processingFixture } from '#test/support/processing.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { citations, inputOf, researchOutput, stageJob } from '#test/support/stage-outputs.ts'
import { HOST_DROPPED_SECTIONS, HOST_TEXT_EDITS } from '#test/fixtures/host-stage-texts.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'

useSystemClock()

const HOST = 'native-agent/3'
const VM = 'shared-vm-agent/4'
const IN_STEP =
  'A migration that changes shared-vm-agent/4’s packs or guides adds the matching native-agent/3 rows; update tests/fixtures/host-stage-texts.ts with them.'

const PAGE = { kind: 'web_page', url: 'https://maker.example/hc49-16mhz.pdf' }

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

describe('host-stage-profile', () => {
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

  test('a host publication carrying a web address is refused, wherever it is', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, profileId: HOST })
    const { fixture } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note, reliesOn } = citations(manifest)
    const token = await running(fixture, research.attemptId)
    const output = (values: object) => researchOutput(research.lot.id, manifest, values)
    const identity = (values: object) => ({
      schema_version: 'research-identity/1',
      subject_id: research.lot.id,
      summary: 'A 16 MHz HC-49 crystal.',
      sources: [note],
      relies_on: reliesOn,
      resolution: 'resolved',
      ...values,
    })
    const described = (source: object) => ({
      description: { text: 'Quartz crystal, HC-49.', sources: [source], confidence: 'medium' },
    })
    const refused: Record<string, object> = {
      'a listed page a value cites': output({ sources: [note, PAGE], ...described(PAGE) }),
      'an unlisted page a value cites': output(described(PAGE)),
      'a page only in the top-level sources': output({ sources: [note, PAGE] }),
      'a datasheet address': output({
        datasheet: { url: PAGE.url, pages: [1], sources: [note] },
      }),
      'a page behind an identity’s MPN': identity({
        mpn: 'HC49-16M',
        mpn_evidence: { sources: [PAGE], confidence: 'medium' },
      }),
    }
    await withClients(async (open) => {
      const client = await open(batch.deps.toolUrl, token)
      const propose = (await client.listTools()).tools.find((tool) => tool.name === 'propose')!
      assert.notMatch(propose.description!, /web_page|web page/)

      for (const [name, proposal] of Object.entries(refused)) {
        const reply = await call(client, 'propose', { proposal })
        assert.strictEqual(
          reply.error,
          'web_source_unavailable',
          `${name}: ${JSON.stringify(reply)}`,
        )
      }
      // A malformed source or datasheet is answered with nothing the session would be refused for.
      const kinds = 'Use one of: note, media_version.'
      const malformed: Record<string, [object, string]> = {
        'no kind': [output({ sources: [{ url: PAGE.url }] }), kinds],
        'an unknown kind': [output({ sources: [{ ...PAGE, kind: 'web' }] }), kinds],
        'a page without its URL': [output({ sources: [{ kind: 'web_page' }] }), kinds],
        'a value’s source': [output(described({ url: PAGE.url })), kinds],
        'an unknown datasheet field': [
          output({ datasheet: { link: PAGE.url, sources: [note] } }),
          'Use only: version, pages, sources.',
        ],
        'a malformed datasheet address': [
          output({ datasheet: { url: 'maker.example/x.pdf', sources: [note] } }),
          'Leave this field out.',
        ],
      }
      for (const [name, [proposal, offered]] of Object.entries(malformed)) {
        const reply = await call(client, 'propose', { proposal })
        assert.strictEqual(reply.error, 'validation_failed', `${name}: ${JSON.stringify(reply)}`)
        const told = JSON.stringify(reply.issues?.map((issue) => issue.reason))
        assert.include(told, offered, name)
        assert.notMatch(told, /web_page|\burl\b/, name)
      }
      // The address may still be mentioned in a note: text is not a source.
      const kept = await call(client, 'propose', {
        proposal: output({
          ...described(note),
          notes: [{ record: 'part', text: `The maker lists it at ${PAGE.url}.` }],
        }),
      })
      assert.strictEqual(kept.ok, true, JSON.stringify(kept))
    })
  })

  test('a host session may give a PDF of the batch as its datasheet', async (t) => {
    let pdf: Awaited<ReturnType<typeof seedPages>> | undefined
    const batch = await formedBatch(t, {
      stageInputs: true,
      images: true,
      profileId: HOST,
      beforeMatch: async (formed, batchId, store) => {
        pdf = await seedPages(formed, store!, batchId, {
          label: 'Datasheet',
          mediaType: 'application/pdf',
          pages: [await patternedPage(300, 400)],
        })
        const lot = await labelledLot(formed, batchId, '16 mhz crystal')
        await linkToLot(formed, batchId, pdf.evidence, lot.id, 1)
      },
    })
    const { fixture } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    await withClients(async (open) => {
      const client = await open(batch.deps.toolUrl, await running(fixture, research.attemptId))
      const fetched = await call(client, 'fetch_evidence', {
        evidence_id: pdf!.evidence,
        version_id: pdf!.version,
      })
      assert.ok(fetched.source, JSON.stringify(fetched))
      const reply = await call(client, 'propose', {
        proposal: researchOutput(research.lot.id, manifest, {
          datasheet: { version: fetched.source, pages: [1], sources: [note] },
        }),
      })
      assert.strictEqual(reply.ok, true, JSON.stringify(reply))
    })
  })

  test('the scripted profile may still cite a listed web page', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(batch.fixture, research.attemptId)
    const { note } = citations(manifest)
    await withClients(async (open) => {
      const client = await open(
        batch.deps.toolUrl,
        await running(batch.fixture, research.attemptId),
      )
      const reply = await call(client, 'propose', {
        proposal: researchOutput(research.lot.id, manifest, { sources: [note, PAGE] }),
      })
      assert.strictEqual(reply.ok, true, JSON.stringify(reply))
    })
  })
})
