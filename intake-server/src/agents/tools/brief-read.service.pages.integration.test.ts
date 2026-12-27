import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  sealedInput,
  stageInput,
  ofKind,
  snapshotOf,
  edit,
  running,
  call,
  toolNames,
  withClients,
  readBatchTakes,
  successorOf,
  requeueResearch,
  allPages,
  currentBrief,
  largeNotes,
} from '#test/support/stage-briefs.ts'
import type { BriefEntryDto, SessionBriefPageDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { resolveSessionCapability } from './capability.service.ts'
import { readBriefPage, retainBriefView, stagePrincipal } from './brief-read.service.ts'
import {
  BRIEF_VIEWS_PER_ATTEMPT,
  briefDigest,
  keepCurrentView,
  keptCurrentView,
} from '#/processing/brief/brief-pages.service.ts'

useSystemClock()

describe('reading a sealed brief', () => {
  test('read_batch gives a /7 lead its brief with full readings; earlier leads keep their view', async (t) => {
    const stage = await formedBatch(t, { stageInputs: true })
    const legacy = await formedBatch(t)
    await edit(stage.fixture, stage.batchId, { kind: 'add_part', label: 'Crystal Part' })
    await withClients(async (open) => {
      const lead = await open(stage.deps.toolUrl, await running(stage.fixture, stage.leadAttempt))
      assert.strictEqual((await toolNames(lead)).includes('read_lot'), false)
      assert.ok(await readBatchTakes(lead, 'page_token'))
      const read = await call(lead, 'read_batch', {})
      assert.strictEqual(read.ok, true, JSON.stringify(read))
      assert.strictEqual(read.brief!.view, 'current')
      assert.strictEqual(read.revision, (await snapshotOf(stage.fixture, stage.batchId)).revision)
      // The lead sees the batch's Parts, which a lot may share.
      const [part] = ofKind(read.brief!.entries, 'part')
      assert.strictEqual(part.label, 'Crystal Part')
      const observations = ofKind(read.brief!.entries, 'observation')
      assert.deepEqual(observations.map((entry) => entry.observation.readings.markings).sort(), [
        ['16 MHz crystal'],
        ['LED 0603 red'],
      ])
      // A page of an older brief gives its own revision as the base for writes, and says a newer
      // one exists.
      const sealed = stageInput((await sealedInput(stage.fixture, stage.leadAttempt)).manifest)
      const old = await call(lead, 'read_batch', { revision: sealed.brief.revision })
      assert.strictEqual(old.revision, sealed.brief.revision)
      assert.deepEqual(old.brief!.newer, { revision: read.revision })

      const legacyLead = await open(
        legacy.deps.toolUrl,
        await running(legacy.fixture, legacy.leadAttempt),
      )
      const view = await call(legacyLead, 'read_batch', {})
      assert.strictEqual(view.ok, true)
      assert.strictEqual(view.brief, undefined)
      assert.strictEqual(
        view.batch!.revision,
        (await snapshotOf(legacy.fixture, legacy.batchId)).revision,
      )
      // An earlier lead keeps its read_batch as it was: no arguments.
      assert.strictEqual(await readBatchTakes(legacyLead, 'page_token'), false)
      assert.strictEqual(
        (await call(legacyLead, 'read_batch', { page_token: 'abc' })).error,
        'validation_failed',
      )
      const { row } = await successorOf(legacy, 'led 0603 red', 'research')
      const legacyResearch = await open(
        legacy.deps.toolUrl,
        await running(legacy.fixture, row.attempt_id),
      )
      assert.strictEqual((await toolNames(legacyResearch)).includes('read_lot'), false)
    })
  })

  test('a current brief past the page bound is refused while earlier views still page', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    const token = await running(fixture, row.attempt_id)
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, token)
      const kept = await call(session, 'read_lot', { lot_id: led.id })
      assert.strictEqual(kept.ok, true)
      // A hundred group instructions of 8,192 four-byte characters: each is its own entry and
      // page, which is past the brief's 64 pages.
      for (let index = 0; index < 100; index += 1) {
        const group = `7c3e1d04-92ab-4f6e-b81d-${index.toString(16).padStart(12, '0')}`
        await fixture.db.pool.query(
          'INSERT INTO media_group(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
          [group, batchId, `Group ${index}`, fixture.identity.actor],
        )
        await fixture.db.pool.query(
          `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
         VALUES(gen_random_uuid(),$1,$2,1,$3,$4)`,
          [batchId, group, '\u{1F4C4}'.repeat(8192), fixture.identity.actor],
        )
      }
      const fresh = await call(session, 'read_lot', { lot_id: led.id })
      assert.strictEqual(fresh.error, 'brief_revision_unavailable')
      const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
      const sealedPage = await call(session, 'read_lot', {
        lot_id: led.id,
        revision: sealed.brief.revision,
      })
      assert.strictEqual(sealedPage.ok, true, JSON.stringify(sealedPage))
      assert.ok(sealedPage.brief!.newer)
      const again = await call(session, 'read_lot', {
        lot_id: led.id,
        page_token: Buffer.from(
          canonicalRecord({
            attemptId: row.attempt_id,
            view: 'current',
            digest: kept.brief!.sha256,
            page: 1,
          }),
        ).toString('base64url'),
      })
      assert.strictEqual(again.ok, true, JSON.stringify(again))
      assert.deepEqual(again.brief!.entries, kept.brief!.entries)
      assert.ok(again.brief!.newer)

      // The lead republishes the crystal's identity. Match queues its successors only once the
      // search settles, so the identity stands; sealing them would pass capacity, so they stay
      // unqueued, and Start says why.
      const crystal = await batch.lot('16 mhz crystal')
      const [identity] = await batch.identities(crystal.id)
      const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
        "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
        [identity.id],
      )
      const before = await batch.successors(crystal.id)
      const lead = await open(batch.deps.toolUrl, await running(fixture, batch.leadAttempt))
      const republished = await call(lead, 'propose', { proposal: value.rows[0].value })
      assert.strictEqual(republished.ok, true, JSON.stringify(republished))
      await settleMatch(fixture)
      // The earlier attempts are superseded; the requeued lots wait for a claim, which can't seal
      // an input past capacity, so each fails alone.
      const attempts = await fixture.db.pool.query<{ id: string; state: string }>(
        'SELECT id, state FROM processing_attempt WHERE id = ANY($1::uuid[]) ORDER BY id',
        [before.map((item) => item.attempt_id)],
      )
      assert.deepEqual(
        attempts.rows.map((item) => item.state),
        before.map(() => 'superseded'),
      )
      // Research's brief carries the long notes; its sealing fails, and only that lot's job fails.
      const research = before.find((item) => item.stage === 'research')!
      const jobs = await fixture.db.pool.query<{ state: string }>(
        'SELECT state FROM processing_job WHERE id=$1',
        [research.job_id],
      )
      assert.strictEqual(jobs.rows[0].state, 'failed')
    })
  })

  test('long group instructions are entries of their own, and all of them page', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    // Eight instructions of 8,192 four-byte characters: together past one entry's 192 KiB.
    const groups: string[] = []
    for (let index = 0; index < 8; index += 1) {
      const group = `7c3e1d04-92ab-4f6e-b81d-${(0x100 + index).toString(16).padStart(12, '0')}`
      groups.push(group)
      await fixture.db.pool.query(
        'INSERT INTO media_group(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
        [group, batchId, `Group ${index}`, fixture.identity.actor],
      )
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,$2,1,$3,$4)`,
        [batchId, group, `${index}${'\u{1F4C4}'.repeat(8191)}`, fixture.identity.actor],
      )
    }
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
      const pages = await allPages(session, led.id, {})
      const instructions = ofKind(
        pages.flatMap((page) => page.entries),
        'instruction',
      )
      assert.deepEqual(instructions.map((entry) => entry.group_id).sort(), [...groups].sort())
      for (const entry of instructions) {
        const index = groups.indexOf(entry.group_id!)
        assert.strictEqual(entry.text, `${index}${'\u{1F4C4}'.repeat(8191)}`)
      }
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

  describe('paging a current brief', () => {
    test('an edit after queueing or between pages never mixes two briefs in one page sequence', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const led = await batch.lot('led 0603 red')
      await largeNotes(fixture, batchId)
      const attemptId = await requeueResearch(fixture, batchId, led.id)
      const manifest = stageInput((await sealedInput(fixture, attemptId)).manifest)
      await withClients(async (open) => {
        const session = await open(batch.deps.toolUrl, await running(fixture, attemptId))

        // An edit between queueing and the first read: the current view has it, the sealed one not.
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: 'Reel of 5000.' })
        const current = await allPages(session, led.id, {})
        const sealed = await allPages(session, led.id, { revision: manifest.brief.revision })
        const hasNote = (pages: SessionBriefPageDto[]) =>
          pages.some((page) =>
            page.entries.some((entry) => entry.kind === 'note' && entry.text === 'Reel of 5000.'),
          )
        assert.strictEqual(hasNote(current), true)
        assert.strictEqual(hasNote(sealed), false)
        assert.ok(BigInt(current[0].revision) > BigInt(manifest.brief.revision))
        assert.strictEqual(current[0].newer, null)
        assert.deepEqual(sealed[0].newer, { revision: current[0].revision })

        // An edit between two current-view pages: page two comes from the first page's revision.
        const first = await call(session, 'read_lot', { lot_id: led.id })
        assert.ok(first.brief!.next_page_token)
        const edited = await edit(fixture, batchId, {
          kind: 'note',
          subject_id: led.id,
          text: 'Second reel found.',
        })
        const second = await call(session, 'read_lot', {
          lot_id: led.id,
          page_token: first.brief!.next_page_token,
        })
        assert.strictEqual(second.ok, true, JSON.stringify(second))
        assert.strictEqual(second.brief!.revision, first.brief!.revision)
        assert.strictEqual(second.brief!.sha256, first.brief!.sha256)
        assert.deepEqual(second.brief!.newer, { revision: edited.revision })

        // The views kept are the ones read most recently: continuing a view keeps it among them.
        for (let index = 0; index < BRIEF_VIEWS_PER_ATTEMPT - 1; index += 1) {
          await edit(fixture, batchId, {
            kind: 'note',
            subject_id: led.id,
            text: `Later ${index}.`,
          })
          assert.strictEqual((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
        }
        const third = await call(session, 'read_lot', {
          lot_id: led.id,
          page_token: second.brief!.next_page_token,
        })
        assert.strictEqual(third.ok, true, JSON.stringify(third))
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: 'One more view.' })
        assert.strictEqual((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
        const fourth = await call(session, 'read_lot', {
          lot_id: led.id,
          page_token: first.brief!.next_page_token,
        })
        assert.strictEqual(fourth.ok, true, JSON.stringify(fourth))

        // Current views are kept within a bound; a token for one no longer kept is refused.
        for (let index = 0; index < BRIEF_VIEWS_PER_ATTEMPT; index += 1) {
          await edit(fixture, batchId, {
            kind: 'note',
            subject_id: led.id,
            text: `Count ${index}.`,
          })
          assert.strictEqual((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
        }
        const evicted = await call(session, 'read_lot', {
          lot_id: led.id,
          page_token: first.brief!.next_page_token,
        })
        assert.strictEqual(evicted.error, 'brief_revision_unavailable')
      })
    })

    test('retiring the groups behind an oversized brief lets it be read and sealed again', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
      const groups: string[] = []
      for (let index = 0; index < 100; index += 1) {
        const group = `7c3e1d04-92ab-4f6e-b81d-${(0x200 + index).toString(16).padStart(12, '0')}`
        groups.push(group)
        await fixture.db.pool.query(
          'INSERT INTO media_group(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
          [group, batchId, `Group ${index}`, fixture.identity.actor],
        )
        await fixture.db.pool.query(
          `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,$2,1,$3,$4)`,
          [batchId, group, '\u{1F4C4}'.repeat(8192), fixture.identity.actor],
        )
      }
      await withClients(async (open) => {
        const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
        assert.strictEqual(
          (await call(session, 'read_lot', { lot_id: led.id })).error,
          'brief_revision_unavailable',
        )
        // The operator ungroups them: their instructions no longer apply.
        for (const group of groups) {
          await fixture.db.pool.query(
            `INSERT INTO media_group_history(id,batch_id,group_id,revision,label,retired,actor_id)
         VALUES(gen_random_uuid(),$1,$2,1,'Retired',true,$3)`,
            [batchId, group, fixture.identity.actor],
          )
        }
        const recovered = await call(session, 'read_lot', { lot_id: led.id })
        assert.strictEqual(recovered.ok, true, JSON.stringify(recovered))
        assert.strictEqual(ofKind(recovered.brief!.entries, 'instruction').length, 0)
      })
      // A new input seals again too.
      const attemptId = await requeueResearch(fixture, batchId, led.id)
      assert.strictEqual(
        stageInput((await sealedInput(fixture, attemptId)).manifest).stage,
        'research',
      )
    })

    test('a continued view dropped by a read at once is kept again with the page it served', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const led = await batch.lot('led 0603 red')
      await largeNotes(fixture, batchId)
      const attemptId = await requeueResearch(fixture, batchId, led.id)
      const token = await running(fixture, attemptId)
      await withClients(async (open) => {
        const session = await open(batch.deps.toolUrl, token)
        const first = await call(session, 'read_lot', { lot_id: led.id })
        assert.ok(first.brief!.next_page_token)
        // The continuation reads the kept view in its snapshot; a read at once then drops it, as a
        // full store's eviction would, before the continuation keeps what it read.
        const read = await transaction(fixture.runner.pool, async (client) => {
          const principal = (await resolveSessionCapability(client, token))!
          return readBriefPage(client, fixture.config, stagePrincipal(principal), {
            page_token: first.brief!.next_page_token!,
          })
        })
        await fixture.db.pool.query('DELETE FROM processing_brief_view WHERE attempt_id=$1', [
          attemptId,
        ])
        await retainBriefView(fixture.runner.pool, attemptId, read)
        // The page's own token still names a kept view.
        const third = await call(session, 'read_lot', {
          lot_id: led.id,
          page_token: read.page.next_page_token,
        })
        assert.strictEqual(third.ok, true, JSON.stringify(third))
        assert.strictEqual(third.brief!.sha256, first.brief!.sha256)
      })
    })

    test('read_lot reads only its own lot, with tokens of its own attempt', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture } = batch
      const { lot: led, row: ledRow } = await successorOf(batch, 'led 0603 red', 'research')
      const { lot: crystal, row: crystalRow } = await successorOf(batch, '16 mhz crystal', 'images')
      await withClients(async (open) => {
        const session = await open(batch.deps.toolUrl, await running(fixture, ledRow.attempt_id))
        const other = await open(batch.deps.toolUrl, await running(fixture, crystalRow.attempt_id))
        assert.ok((await toolNames(session)).includes('read_lot'))
        assert.strictEqual(
          (await call(session, 'read_lot', { lot_id: crystal.id })).error,
          'tool_not_allowed',
        )
        const own = await call(session, 'read_lot', { lot_id: led.id })
        assert.strictEqual(own.ok, true, JSON.stringify(own))
        const theirs = await call(other, 'read_lot', { lot_id: crystal.id })
        assert.strictEqual(theirs.ok, true)
        // A token names its attempt's view; another session's token or a made-up one is refused.
        const token = Buffer.from(
          canonicalRecord({
            attemptId: crystalRow.attempt_id,
            view: 'current',
            digest: theirs.brief!.sha256,
            page: 1,
          }),
        ).toString('base64url')
        assert.strictEqual(
          (await call(session, 'read_lot', { lot_id: led.id, page_token: token })).error,
          'validation_failed',
        )
        assert.strictEqual(
          (await call(session, 'read_lot', { lot_id: led.id, page_token: 'abc' })).error,
          'validation_failed',
        )
        assert.strictEqual(
          (await call(session, 'read_lot', { lot_id: led.id, revision: '999999' })).error,
          'brief_revision_unavailable',
        )
      })
    })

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

    test("reads at once keep the view bound and don't fail on each other", async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
      await withClients(async (open) => {
        // Two connections of the same run, as a provider may open.
        const token = await running(fixture, row.attempt_id)
        const session = await open(batch.deps.toolUrl, token)
        const second = await open(batch.deps.toolUrl, token)
        // Two first reads of the same view at once.
        const same = await Promise.all([
          call(session, 'read_lot', { lot_id: led.id }),
          call(session, 'read_lot', { lot_id: led.id }),
        ])
        assert.deepEqual(
          same.map((read) => read.ok),
          [true, true],
        )
        for (let index = 0; index < BRIEF_VIEWS_PER_ATTEMPT - 1; index += 1) {
          await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: `View ${index}.` })
          assert.strictEqual((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
        }
        // Two new views at once on a full store: the bound still holds.
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: 'One more.' })
        const first = call(session, 'read_lot', { lot_id: led.id })
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: 'And another.' })
        const reads = await Promise.all([first, call(second, 'read_lot', { lot_id: led.id })])
        assert.ok(reads.every((read) => read.ok))
        const kept = await fixture.db.pool.query(
          'SELECT 1 FROM processing_brief_view WHERE attempt_id=$1',
          [row.attempt_id],
        )
        assert.ok(kept.rowCount! <= BRIEF_VIEWS_PER_ATTEMPT)
      })
    })
  })
})
