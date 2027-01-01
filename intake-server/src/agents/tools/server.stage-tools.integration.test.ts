import { successorOf, toolNames } from '#test/support/stage-briefs.ts'
import { running, withClients } from '#test/support/stage-sessions.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { schemas, validate, type BriefEntryDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { formedBatch } from '#test/support/lot-pipeline.ts'

import {
  STAGE_ONLY_PROFILES,
  EXAMINE_GUIDE,
  guideRows,
  observe,
  CATALOGUE,
} from '#test/support/stage-profile.ts'
import { stageJob } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('the tools a stage session is offered', () => {
  interface ToolResult {
    ok: boolean
    error?: string
    sections?: { section: string; title: string }[]
    section?: { section: string; title: string; text: string }
    vocabulary?: {
      entries: Extract<BriefEntryDto, { kind: 'vocabulary' }>[]
      total: number
      next_page_token?: string
    }
  }

  /** A tool's structured result, checked against the tool result contract as it arrived. */
  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args })
    validate('SessionToolResult', result.structuredContent)
    return result.structuredContent as unknown as ToolResult
  }

  for (const profileId of STAGE_ONLY_PROFILES) {
    test(`read_guide serves ${profileId}’s sealed sections, the same for every session of the profile`, async (t) => {
      const batch = await formedBatch(t, { profileId })
      const { fixture, deps, leadAttempt } = batch
      const { row: research } = await successorOf(batch, 'led 0603 red', 'research')
      const { row: images } = await successorOf(batch, 'led 0603 red', 'images')
      const { row: other } = await successorOf(batch, '16 mhz crystal', 'research')
      const leadToken = await running(fixture, leadAttempt)
      const researchToken = await running(fixture, research.attempt_id)
      const imagesToken = await running(fixture, images.attempt_id)
      const otherToken = await running(fixture, other.attempt_id)
      const examineGuide = await guideRows(fixture, profileId, 'examine')
      await withClients(async (open) => {
        const lead = await open(deps.toolUrl, leadToken)
        const researcher = await open(deps.toolUrl, researchToken)
        const imager = await open(deps.toolUrl, imagesToken)
        const peer = await open(deps.toolUrl, otherToken)
        assert.ok((await toolNames(lead)).includes('read_guide'))
        assert.ok((await toolNames(imager)).includes('read_guide'))

        const listed = await call(lead, 'read_guide', {})
        assert.strictEqual(listed.ok, true)
        assert.deepEqual(
          listed.sections!.map((item) => item.section),
          EXAMINE_GUIDE,
        )
        assert.ok(listed.sections!.every((item) => item.title.length > 0))

        const lookAlikes = await call(lead, 'read_guide', { section: 'logo-look-alikes' })
        assert.strictEqual(
          lookAlikes.section!.text,
          examineGuide.find((item) => item.section === 'logo-look-alikes')!.text,
        )
        assert.match(lookAlikes.section!.text, /dtc1/)
        // Two Research sessions of the profile read the same text, and it is Examine's too.
        const first = await call(researcher, 'read_guide', { section: 'logo-look-alikes' })
        const second = await call(peer, 'read_guide', { section: 'logo-look-alikes' })
        assert.strictEqual(first.section!.text, lookAlikes.section!.text)
        assert.strictEqual(second.section!.text, first.section!.text)

        // A section of another stage's guide, or none at all, is a correctable refusal.
        const crop = await call(lead, 'read_guide', { section: 'framing' })
        assert.strictEqual(crop.ok, false)
        assert.strictEqual(crop.error, 'validation_failed')
        assert.strictEqual((await call(imager, 'read_guide', { section: 'framing' })).ok, true)

        // A section added after the profile was sealed stops the guide being served at all.
        await fixture.db.pool.query(
          `INSERT INTO processing_stage_guide(profile_id,stage,section,position,title,text_bytes,text_digest)
         VALUES($1,'examine','extra',8,'Extra',convert_to('Added later.','UTF8'),
           sha256(convert_to('Added later.','UTF8')))`,
          [profileId],
        )
        for (const args of [{}, { section: 'extra' }, { section: 'logos' }]) {
          const refused = await call(lead, 'read_guide', args)
          assert.strictEqual(refused.ok, false)
          assert.strictEqual(refused.error, 'tool_failed')
        }
        assert.strictEqual((await call(researcher, 'read_guide', { section: 'logos' })).ok, true)
      })
    })
  }

  test('a stage session’s propose description writes out every source kind a proposal may rely on', async (t) => {
    const { fixture, deps, leadAttempt } = await formedBatch(t)
    const token = await running(fixture, leadAttempt)
    await withClients(async (open) => {
      const { tools } = await (await open(deps.toolUrl, token)).listTools()
      const { description = '' } = tools.find((tool) => tool.name === 'propose')!
      const written = [...description.matchAll(/\{"kind":"(\w+)"([^}]*)\}/g)]
        .filter(([, kind]) => kind !== 'web_page')
        .map(([, kind, rest]) => [
          kind,
          ['kind', ...[...rest.matchAll(/"(\w+)":/g)].map(([, field]) => field)].sort(),
        ])
      const accepted = schemas.ProcessingReliance.properties.sources.items.anyOf.map((source) => [
        source.properties.kind.const,
        [...source.required].sort(),
      ])
      assert.deepEqual(written.sort(), accepted.sort())
      // What the handler refuses, or takes, beyond the examples' shapes.
      for (const rule of [
        'an earlier one of yours or, in Research, the identity in your brief',
        'No output relies on a facts proposal, and examine-facts/1 relies on no proposal at all',
        'a delivered photo or note, written the same way, or for Research a web page',
      ]) {
        assert.ok(description.includes(rule), rule)
      }
    })
  })

  test('only a Research session of a batch with Auto tags on is shown anything about tags', async (t) => {
    const offered = async (autoTags: boolean, stage: 'research' | 'images') => {
      const batch = await formedBatch(t, { profileId: 'shared-vm-agent/4', autoTags })
      const { row } = await successorOf(batch, 'led 0603 red', stage)
      const token = await running(batch.fixture, row.attempt_id)
      let listed: { name: string; text: string }[] = []
      await withClients(async (open) => {
        const { tools } = await (await open(batch.deps.toolUrl, token)).listTools()
        listed = tools.map((tool) => ({ name: tool.name, text: JSON.stringify(tool) }))
      })
      return listed
    }
    const aboutTags = (tools: Awaited<ReturnType<typeof offered>>) =>
      tools.filter(({ text }) => /\btags?\b/i.test(text)).map(({ name }) => name)
    assert.deepEqual(aboutTags(await offered(true, 'research')).sort(), ['propose', 'read_tags'])
    assert.isEmpty(aboutTags(await offered(false, 'research')))
    assert.isEmpty(aboutTags(await offered(true, 'images')))
  })

  test('read_vocabulary lists the batch’s catalogue records by kind and name, in pages', async (t) => {
    const batch = await formedBatch(t, { profileId: 'shared-vm-agent/4' })
    const { fixture, deps, batchId, leadAttempt } = batch
    const { ids, contextId } = await observe(fixture, batchId, CATALOGUE)
    const { row: research } = await successorOf(batch, 'led 0603 red', 'research')
    const { row: images } = await successorOf(batch, 'led 0603 red', 'images')
    const researchToken = await running(fixture, research.attempt_id)
    const imagesToken = await running(fixture, images.attempt_id)
    const leadToken = await running(fixture, leadAttempt)
    await withClients(async (open) => {
      const researcher = await open(deps.toolUrl, researchToken)
      assert.strictEqual(
        (await toolNames(await open(deps.toolUrl, imagesToken))).includes('read_vocabulary'),
        false,
      )
      assert.strictEqual(
        (await toolNames(await open(deps.toolUrl, leadToken))).includes('read_vocabulary'),
        false,
      )

      const all = await call(researcher, 'read_vocabulary', {})
      assert.strictEqual(all.ok, true)
      assert.strictEqual(all.vocabulary!.total, 4)
      assert.strictEqual(all.vocabulary!.next_page_token, undefined)
      const category = all.vocabulary!.entries.find(
        (entry) => entry.reference.model === 'category',
      )!
      assert.deepEqual(category.reference, {
        observation_id: ids[0],
        target_context_id: contextId,
        model: 'category',
        pk: '12',
      })
      assert.strictEqual(category.label, 'Diodes')
      assert.strictEqual(
        all.vocabulary!.entries.some((entry) => (entry.reference.model as string) === 'part'),
        false,
      )

      const companies = await call(researcher, 'read_vocabulary', { kind: 'company' })
      assert.deepEqual(
        companies.vocabulary!.entries.map((entry) => entry.label),
        ['Diodes Incorporated'],
      )
      assert.deepEqual(companies.vocabulary!.entries[0].mapping, {
        kind: 'company',
        manufacturer: true,
        supplier: false,
      })
      const diodes = await call(researcher, 'read_vocabulary', { search: 'DIOD' })
      assert.deepEqual(diodes.vocabulary!.entries.map((entry) => entry.label).sort(), [
        'Diodes',
        'Diodes Incorporated',
        'Diodes: Forward Voltage',
      ])

      // More than a page continues with its token, under the same filter only.
      await observe(
        fixture,
        batchId,
        Array.from({ length: 60 }, (_, index) => ({
          model: 'category',
          pk: String(100 + index),
          label: `Category ${String(index).padStart(2, '0')}`,
          mapping: { kind: 'category' },
        })),
      )
      const first = await call(researcher, 'read_vocabulary', { kind: 'category' })
      assert.strictEqual(first.vocabulary!.total, 61)
      assert.strictEqual(first.vocabulary!.entries.length, 50)
      const token = first.vocabulary!.next_page_token!
      assert.ok(token)
      const second = await call(researcher, 'read_vocabulary', {
        kind: 'category',
        page_token: token,
      })
      assert.strictEqual(second.vocabulary!.entries.length, 11)
      assert.strictEqual(second.vocabulary!.next_page_token, undefined)
      const labels = [...first.vocabulary!.entries, ...second.vocabulary!.entries].map(
        (entry) => entry.label,
      )
      assert.strictEqual(new Set(labels).size, 61)
      const mismatched = await call(researcher, 'read_vocabulary', {
        kind: 'company',
        page_token: token,
      })
      assert.strictEqual(mismatched.ok, false)
      assert.strictEqual(mismatched.error, 'validation_failed')

      // A record that sorts before the page boundary, added between pages, makes the token stale
      // rather than repeat or skip an entry.
      await observe(fixture, batchId, [
        { model: 'category', pk: '99', label: 'Category 00a', mapping: { kind: 'category' } },
      ])
      const stale = await call(researcher, 'read_vocabulary', {
        kind: 'category',
        page_token: token,
      })
      assert.strictEqual(stale.ok, false)
      assert.strictEqual(stale.error, 'stale')
    })
  })

  /** A token's cursor with another offset, as a session could forge it. */
  function withOffset(token: string, offset: number) {
    const cursor = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as object
    return Buffer.from(canonicalRecord({ ...cursor, offset }), 'utf8').toString('base64url')
  }

  test('vocabulary tokens hold any search and only the offsets they were issued with', async (t) => {
    const batch = await formedBatch(t, { profileId: 'shared-vm-agent/4' })
    const { fixture, deps, batchId } = batch
    // The longest search, in four-byte characters, within the batch's 100 read observations.
    const search = '\u{1F50C}'.repeat(100)
    await observe(
      fixture,
      batchId,
      Array.from({ length: 51 }, (_, index) => ({
        model: 'company',
        pk: String(500 + index),
        label: `${search} ${index}`,
        mapping: { kind: 'company', manufacturer: false, supplier: true },
      })),
    )
    await observe(fixture, batchId, [
      { model: 'category', pk: '77', label: 'ΟΣ cores', mapping: { kind: 'category' } },
    ])
    const { row: research } = await successorOf(batch, 'led 0603 red', 'research')
    const token = await running(fixture, research.attempt_id)
    await withClients(async (open) => {
      const researcher = await open(deps.toolUrl, token)
      // Searches fold case as Unicode does: a capital sigma and a final one find each other.
      for (const sigma of ['Σ', 'σ', 'ς', 'οσ c']) {
        const found = await call(researcher, 'read_vocabulary', { search: sigma })
        assert.deepEqual(
          found.vocabulary!.entries.map((entry) => entry.label),
          ['ΟΣ cores'],
          sigma,
        )
      }
      // A search is literal text, not a pattern.
      assert.strictEqual(
        (await call(researcher, 'read_vocabulary', { search: '.*' })).vocabulary!.total,
        0,
      )
      const plugs = await call(researcher, 'read_vocabulary', { search })
      assert.strictEqual(plugs.vocabulary!.total, 51)
      const next = plugs.vocabulary!.next_page_token!
      const rest = await call(researcher, 'read_vocabulary', { search, page_token: next })
      assert.strictEqual(rest.ok, true)
      assert.strictEqual(rest.vocabulary!.entries.length, 1)
      // Another spelling of the same cursor, with its keys reordered, is not a token the tool issued.
      const cursor = JSON.parse(Buffer.from(next, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >
      const reordered = Buffer.from(
        JSON.stringify({ offset: cursor.offset, list: cursor.list, filter: cursor.filter }),
        'utf8',
      ).toString('base64url')
      const respelled = await call(researcher, 'read_vocabulary', { search, page_token: reordered })
      assert.strictEqual(respelled.ok, false)
      assert.strictEqual(respelled.error, 'validation_failed')
      // An offset the tool didn't issue, inside the list or past it, is refused, not served.
      for (const offset of [1, 100]) {
        const forged = await call(researcher, 'read_vocabulary', {
          search,
          page_token: withOffset(next, offset),
        })
        assert.strictEqual(forged.ok, false, String(offset))
        assert.strictEqual(forged.error, 'validation_failed', String(offset))
      }
    })
  })

  describe('the guides a host session is served', () => {
    test('each stage’s host guide is served, without the web-only section', async (t) => {
      const batch = await formedBatch(t, { profileId: 'native-agent/3' })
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
