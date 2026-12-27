import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { BriefEntryDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import {
  BRIEF_OPENING_MAX_BYTES,
  briefDigest,
  keepCurrentView,
  keptCurrentView,
} from './brief-pages.service.ts'
import { MAX_PROCESSING_INPUT_BYTES } from '#/processing/limits.ts'
import { openingText } from '#/agents/session/session-runner.service.ts'
import {
  sealedInput,
  stageInput,
  ofKind,
  edit,
  running,
  call,
  withClients,
  largeNotes,
  requeueResearch,
  allPages,
  currentBrief,
  successorOf,
} from '#test/support/stage-briefs.ts'
import { transaction } from '#/db/database.ts'
import { canonicalRecord } from '@invimport/contracts/json'

useSystemClock()

describe('paging a brief within its bounds', () => {
  test('a large brief keeps the manifest under its cap, its opening within budget and its pages sealed', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await batch.lot('led 0603 red')
    await largeNotes(fixture, batchId)
    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.id,
      quantity: { mode: 'set', value: '480' },
    })
    const attemptId = await requeueResearch(fixture, batchId, led.id)
    const sealed = await sealedInput(fixture, attemptId)
    const manifest = stageInput(sealed.manifest)
    // Start pins the lot's stable identity, as stable-identity queueing does.
    const [identity] = await batch.identities(led.id)
    assert.deepEqual(manifest.pinned_proposal_ids, [identity.id])
    assert.ok(sealed.bytes.length <= MAX_PROCESSING_INPUT_BYTES)
    const stored = manifest.brief.pages.filter((page) => !page.entries)
    assert.ok(stored.length > 0, 'some pages are only in the page store')
    const rows = await fixture.db.pool.query<{ page_index: number }>(
      'SELECT page_index FROM processing_input_page WHERE input_id=$1 ORDER BY page_index',
      [sealed.inputId],
    )
    assert.deepEqual(
      rows.rows.map((row) => row.page_index),
      stored.map((page) => page.index),
    )

    // The opening renders what fits and names where the rest is.
    const opening = JSON.parse(openingText(manifest, 0, false, attemptId)) as {
      brief: {
        entries: BriefEntryDto[]
        rest: { tool: string; arguments: { lot_id: string; page_token: string } } | null
      }
    }
    // The rendered brief, with where the rest is, fits the budget, and holds as much as fits.
    assert.ok(Buffer.byteLength(JSON.stringify(opening.brief)) <= BRIEF_OPENING_MAX_BYTES)
    assert.ok(Buffer.byteLength(JSON.stringify(opening.brief)) > BRIEF_OPENING_MAX_BYTES - 20000)
    assert.strictEqual(opening.brief.rest!.tool, 'read_lot')
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, attemptId))
      const rest = await call(session, 'read_lot', opening.brief.rest!.arguments)
      assert.strictEqual(rest.ok, true, JSON.stringify(rest))
      assert.strictEqual(rest.brief!.view, 'sealed')

      // The lot edit is held only in a stored page; editing the lot again leaves that page as sealed.
      const sealedPages = await allPages(session, led.id, { revision: manifest.brief.revision })
      assert.strictEqual(sealedPages.length, manifest.brief.pages.length)
      const editPage = sealedPages.find((page) =>
        page.entries.some((entry) => entry.kind === 'lot_edit' && entry.lot_id === led.id),
      )!
      assert.ok(stored.some((page) => page.index === editPage.page))
      await edit(fixture, batchId, {
        kind: 'lot',
        id: led.id,
        quantity: { mode: 'set', value: '500' },
      })
      const again = await allPages(session, led.id, { revision: manifest.brief.revision })
      const [lotEdit] = ofKind(again[editPage.page - 1].entries, 'lot_edit')
      assert.deepEqual(lotEdit.quantity, { mode: 'set', value: '480' })
      assert.ok(again[editPage.page - 1].newer, 'the page says a newer brief exists')
      const current = await allPages(session, led.id, {})
      const [now] = ofKind(
        current.flatMap((page) => page.entries),
        'lot_edit',
      ).filter((entry) => entry.lot_id === led.id)
      assert.deepEqual(now.quantity, { mode: 'set', value: '500' })
    })
  })

  test('an entry larger than a page has a page of its own', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await batch.lot('led 0603 red')
    // The longest note capture allows, in four-byte characters: over 32 KiB as one entry.
    await edit(fixture, batchId, {
      kind: 'note',
      subject_id: led.id,
      text: '\u{1F4C4}'.repeat(8192),
    })
    const attemptId = await requeueResearch(fixture, batchId, led.id)
    const manifest = stageInput((await sealedInput(fixture, attemptId)).manifest)
    const alone = manifest.brief.pages.find((page) =>
      page.entries?.some((entry) => entry.kind === 'note' && entry.text.length === 16384),
    )
    assert.ok(alone, 'the note is sealed')
    assert.strictEqual(alone.entry_count, 1)
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, attemptId))
      const pages = await allPages(session, led.id, {})
      assert.ok(pages.some((page) => page.entries.length === 1 && page.entries[0].kind === 'note'))
    })
  })

  describe('keeping a current view', () => {
    test('a kept current view larger than the default JSON bound reads back', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture } = batch
      const { row } = await successorOf(batch, 'led 0603 red', 'research')
      const manifest = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
      const base = await currentBrief(fixture, batch.batchId, manifest)
      // About 400 KiB of notes: past the 256 KiB a retained document parses to by default.
      const notes: BriefEntryDto[] = Array.from({ length: 50 }, (_, index) => ({
        kind: 'note',
        source: 'human',
        note_id: `7c3e1d04-92ab-4f6e-b81d-${index.toString(16).padStart(12, '0')}`,
        subject_id: null,
        evidence_id: null,
        group_id: null,
        text: 'n'.repeat(8000),
        text_sha256: 'a'.repeat(64),
        actor_id: fixture.identity.actor,
        created_at: '2026-11-25T00:00:00.000Z',
      }))
      const large = {
        ...base,
        sections: base.sections.map((section) =>
          section.name === 'human' ? { ...section, count: section.count + notes.length } : section,
        ),
        entries: [...base.entries.slice(0, 1), ...notes, ...base.entries.slice(1)],
      }
      assert.ok(Buffer.byteLength(canonicalRecord(large)) > 256 * 1024)
      const read = await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(await keepCurrentView(client, row.attempt_id, large), true)
        return keptCurrentView(client, row.attempt_id, briefDigest(large))
      })
      assert.strictEqual(canonicalRecord(read), canonicalRecord(large))
    })
  })
})
