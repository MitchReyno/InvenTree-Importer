import { useSystemClock } from '#test/support/clocks.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { assert, test, describe } from 'vitest'

import { randomUUID } from 'node:crypto'
import type {
  BriefEntryDto,
  MediaEditDto,
  MediaSnapshotDto,
  SessionBriefDto,
  SessionBriefPageDto,
} from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'

import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { resolveSessionCapability } from '#/agents/tools/capability.service.ts'
import { lockInboxBatch, readSessionInbox } from '#/agents/tools/inbox.service.ts'
import { deliverInstructions } from '#/agents/instructions.service.ts'
import { readBriefPage, retainBriefView } from '#/agents/tools/brief-read.service.ts'

import {
  BRIEF_VIEWS_PER_ATTEMPT,
  briefDigest,
  keepCurrentView,
  keptCurrentView,
} from '#/processing/brief/brief-pages.service.ts'

import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'

import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { canonicalRecord } from '@invimport/contracts/json'

import {
  sealedInput,
  stageInput,
  inlineEntries,
  ofKind,
  packDigest,
  currentBrief,
  snapshotOf,
  edit,
  running,
  call,
  toolNames,
  withClients,
  successorOf,
  SHARED,
  largeNotes,
  requeueResearch,
  allPages,
  groupedInstructions,
  historyInstructions,
  pendingInstructions,
} from '#test/support/stage-briefs.ts'

useSystemClock()

describe('stage-briefs', () => {
  test('under the switch the lead and its successors seal briefs with their stages’ sections', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, leadAttempt } = batch
    const lead = stageInput((await sealedInput(fixture, leadAttempt)).manifest)
    assert.strictEqual(lead.tool_profile_version, 'native-session-stage-tools/1')
    assert.strictEqual(lead.stage_instructions_sha256, await packDigest(fixture, 'examine'))
    assert.deepEqual(
      lead.brief.sections.map((section) => section.name),
      [...SHARED, 'observations', 'lots', 'parts'],
    )

    const { lot: led, row: researchRow } = await successorOf(batch, 'led 0603 red', 'research')
    const { row: imagesRow } = await successorOf(batch, 'led 0603 red', 'images')
    const crystal = await batch.lot('16 mhz crystal')
    const research = stageInput((await sealedInput(fixture, researchRow.attempt_id)).manifest)
    const images = stageInput((await sealedInput(fixture, imagesRow.attempt_id)).manifest)
    assert.strictEqual(research.stage_instructions_sha256, await packDigest(fixture, 'research'))
    assert.strictEqual(images.stage_instructions_sha256, await packDigest(fixture, 'images'))
    assert.deepEqual(
      research.brief.sections.map((section) => [section.name, section.count > 0]),
      [
        ['batch', true],
        ['human', true],
        ['asked', false],
        ['evidence', true],
        // The lot's Match state; the vocabulary is the batch's observed records, none here.
        ['match', true],
        ['identity', true],
        ['observations', true],
        ['vocabulary', false],
      ],
    )
    const entries = inlineEntries(research)
    const [batchEntry] = ofKind(entries, 'batch')
    assert.strictEqual(batchEntry.title, 'Synthetic manual processing')
    const identities = ofKind(entries, 'identity')
    assert.deepEqual(
      identities.map((entry) => entry.proposal_id),
      research.pinned_proposal_ids,
    )
    // Each identity carries the proposal as Examine published it, not only its id.
    assert.strictEqual(identities[0].proposal.summary, 'Identity from the label: led 0603 red.')
    assert.strictEqual(identities[0].proposal.schema_version, 'examine-identity/2')
    assert.deepEqual(identities[0].proposal.relies_on.fields, ['markings', 'identity'])
    const [note] = ofKind(entries, 'note').filter((entry) => entry.text.includes('16 MHz'))
    assert.strictEqual(note.source, 'human')
    // An evidence note says which photo it is about.
    const [tray] = ofKind(entries, 'evidence')
    assert.strictEqual(note.evidence_id, tray.evidence_id)
    assert.strictEqual(note.subject_id, null)
    const own = ofKind(entries, 'observation').map((entry) => entry.observation.id)
    assert.deepEqual(own, led.evidence_observation_ids)
    // The photo lists the regions both lots were read from, each with its lot.
    const [photo] = ofKind(entries, 'evidence')
    assert.strictEqual(photo.label, 'Tray')
    assert.deepEqual(
      photo.regions.map((region) => region.lot_id).sort(),
      [led.id, crystal.id].sort(),
    )
    // Images keeps the crystal on the same photo out of frame; its own item is not listed there.
    const keepOut = ofKind(inlineEntries(images), 'keep_out')
    assert.deepEqual(
      keepOut.map((entry) => entry.observation_id),
      crystal.evidence_observation_ids,
    )
    assert.strictEqual(ofKind(inlineEntries(images), 'identity').length, 0)
    // The lead was sealed before it had read anything; its current brief carries every
    // observation with its full readings, and every lot.
    assert.strictEqual(ofKind(inlineEntries(lead), 'observation').length, 0)
    const leadNow = await currentBrief(fixture, batch.batchId, lead)
    assert.deepEqual(
      ofKind(leadNow.entries, 'observation')
        .map((entry) => entry.observation.readings.markings)
        .sort(),
      [['16 MHz crystal'], ['LED 0603 red']],
    )
    assert.deepEqual(
      ofKind(leadNow.entries, 'lot')
        .map((entry) => entry.lot_id)
        .sort(),
      (await snapshotOf(fixture, batch.batchId)).lots.map((item) => item.id).sort(),
    )
  })

  test('an edit after queueing or between pages never mixes two briefs in one page sequence', async (t) => {
    const batch = await formedBatch(t)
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
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: `Later ${index}.` })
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
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: `Count ${index}.` })
        assert.strictEqual((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
      }
      const evicted = await call(session, 'read_lot', {
        lot_id: led.id,
        page_token: first.brief!.next_page_token,
      })
      assert.strictEqual(evicted.error, 'brief_revision_unavailable')
    })
  })

  test('a question its job has moved past reads as superseded in the brief', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, deps, batchId, leadAttempt } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    assert.strictEqual(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const lead = (await sealedInput(fixture, leadAttempt)).manifest
    const stateOf = async () => {
      const [question] = ofKind((await currentBrief(fixture, batchId, lead)).entries, 'question')
      return question.state
    }
    assert.strictEqual(await stateOf(), 'open')
    // Research is started again: the question's attempt is no longer the job's, as the
    // Processing read also shows.
    await requeueResearch(fixture, batchId, led.id)
    assert.strictEqual(await stateOf(), 'superseded')
    const processing = (await fixture.http(`/batches/${batchId}/processing`)).value as {
      jobs: { questions: { state: string }[] }[]
    }
    assert.deepEqual(
      processing.jobs.flatMap((job) => job.questions.map((question) => question.state)),
      ['superseded'],
    )
  })

  test('retiring the groups behind an oversized brief lets it be read and sealed again', async (t) => {
    const batch = await formedBatch(t)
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

  test('a /7 session keeps an instruction it read before the ungroup, and isn’t woken by a withdrawn one', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, deps, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    // The session runs, reading the batch's instruction, and waits on its question.
    await fixture.db.pool.query(
      `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,NULL,1,'Count every reel',$2)`,
      [batchId, fixture.identity.actor],
    )
    await deliverInstructions(fixture.api.pool, fixture.config, batchId)
    assert.strictEqual(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    // A group instruction arrives after; then its group is ungrouped before the session reads it.
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = async () =>
      (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM media_batch WHERE batch_id=$1',
          [batchId],
        )
      ).rows[0].revision
    const media = async (change: MediaEditDto['change']) =>
      (await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
        expected_revision: await revision(),
        change,
      })) as MediaSnapshotDto
    const grouped = await media({ kind: 'group', label: 'Shelf' })
    const group = grouped.groups[0].id
    await fixture.db.pool.query(
      `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3)`,
      [batchId, group, fixture.identity.actor],
    )
    await deliverInstructions(fixture.api.pool, fixture.config, batchId)
    await media({ kind: 'ungroup', group_id: group })
    // Nothing left to deliver: the wake doesn't resume it.
    const resumed = await transaction(fixture.runner.pool, (client) =>
      queueSessionResume(client, row.job_id),
    )
    assert.strictEqual(resumed, undefined)
    // The instruction it read stays in its history; the withdrawn one isn't there.
    assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), ['Count every reel'])

    const groupInstruction = async (label: string, text: string) => {
      const made = await media({ kind: 'group', label })
      const id = made.groups.find((item) => item.label === label)!.id
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,$2,1,$3,$4)`,
        [batchId, id, text, fixture.identity.actor],
      )
      await deliverInstructions(fixture.api.pool, fixture.config, batchId)
      return id
    }

    // A wake racing an ungroup that holds the batch waits for it, then sees the withdrawal.
    const bin = await groupInstruction('Bin', 'Keep the bin apart')
    const holder = await fixture.db.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [batchId])
      await holder.query(
        `INSERT INTO agent_session_inbox_withdrawal(item_id)
       SELECT id FROM agent_session_inbox WHERE session_lineage_id=$1 AND payload->>'group_id'=$2`,
        [row.job_id, bin],
      )
      const waking = transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, row.job_id),
      )
      // Wait until the wake is blocked on the batch row, so the ordering is the one under test.
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      for (let tries = 0; ; tries++) {
        const blocked = await fixture.db.pool.query(
          `SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,
          [holderPid],
        )
        if (blocked.rowCount) {
          break
        }
        assert.ok(tries < 100, 'the wake never waited on the batch')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query('COMMIT')
      assert.strictEqual(await waking, undefined)
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }

    // Queued for an item withdrawn before its claim, the session goes back to waiting, no turn run.
    const drawer = await groupInstruction('Drawer', 'Check the drawer')
    const queued = await transaction(fixture.runner.pool, (client) =>
      queueSessionResume(client, row.job_id),
    )
    assert.strictEqual(queued, row.attempt_id)
    const turns = async () =>
      (
        await fixture.db.pool.query<{ turn_count: string; session_state: string }>(
          'SELECT turn_count::text, session_state FROM agent_session WHERE attempt_id=$1',
          [row.attempt_id],
        )
      ).rows[0]
    const before = await turns()
    await media({ kind: 'ungroup', group_id: drawer })
    assert.strictEqual(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    assert.deepEqual(await turns(), {
      turn_count: before.turn_count,
      session_state: 'waiting_input',
    })

    // An interrupted session woken for an item withdrawn before its claim stays interrupted.
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='interrupted' WHERE attempt_id=$1",
      [row.attempt_id],
    )
    const crate = await groupInstruction('Crate', 'Mind the crate')
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => queueSessionResume(client, row.job_id)),
      row.attempt_id,
    )
    await media({ kind: 'ungroup', group_id: crate })
    assert.strictEqual(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'interrupted',
    )
    assert.deepEqual(await turns(), { turn_count: before.turn_count, session_state: 'interrupted' })
    const attempt = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [row.attempt_id],
    )
    assert.strictEqual(attempt.rows[0].state, 'interrupted')
  })

  test('Start pins the lot’s own identity, not another lot’s that cites its observations', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const [ledIdentity] = await batch.identities(led.id)
    // The lead publishes an identity about the crystal that also cites the LED lot's set.
    const value = await fixture.db.pool.query<{ value: { sources: unknown[] } }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [ledIdentity.id],
    )
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(fixture, leadAttempt))
      const published = await call(lead, 'propose', {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: 'The crystal, read beside the LED reel.',
          sources: value.rows[0].value.sources,
          relies_on: {
            fields: ['identity'],
            sources: [
              ...value.rows[0].value.sources,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: crystal.observation_set_version,
              },
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      })
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    })
    const attemptId = await requeueResearch(fixture, batchId, led.id)
    const manifest = stageInput((await sealedInput(fixture, attemptId)).manifest)
    assert.deepEqual(manifest.pinned_proposal_ids, [ledIdentity.id])
  })

  test('an operator’s exclusion is a human lot edit with its own id', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { lot: crystal, row } = await successorOf(batch, '16 mhz crystal', 'research')
    const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
    assert.strictEqual(ofKind(inlineEntries(sealed), 'lot_edit').length, 0)
    await edit(fixture, batchId, { kind: 'lot_exclusion', lot_id: crystal.id, reason: 'Not ours' })
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
      const excluded = ofKind(
        (await allPages(session, crystal.id, {})).flatMap((page) => page.entries),
        'lot_edit',
      )
      assert.strictEqual(excluded.length, 1)
      assert.strictEqual(excluded[0].excluded!.reason, 'Not ours')
      // Clearing the exclusion of an otherwise untouched agent lot leaves no human edit; setting
      // it again gives a new state, so a new id.
      await edit(fixture, batchId, { kind: 'lot_exclusion', lot_id: crystal.id, reason: null })
      const cleared = ofKind(
        (await allPages(session, crystal.id, {})).flatMap((page) => page.entries),
        'lot_edit',
      )
      assert.strictEqual(cleared.length, 0)
      await edit(fixture, batchId, {
        kind: 'lot_exclusion',
        lot_id: crystal.id,
        reason: 'Not ours',
      })
      const again = ofKind(
        (await allPages(session, crystal.id, {})).flatMap((page) => page.entries),
        'lot_edit',
      )
      assert.notStrictEqual(again[0].edit_id, excluded[0].edit_id)
      // The sealed view is unchanged.
      const sealedEntries = (
        await allPages(session, crystal.id, { revision: sealed.brief.revision })
      ).flatMap((page) => page.entries)
      assert.strictEqual(ofKind(sealedEntries, 'lot_edit').length, 0)
    })
  })

  test('a continued view dropped by a read at once is kept again with the page it served', async (t) => {
    const batch = await formedBatch(t)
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
        return readBriefPage(client, fixture.config, principal, {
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

  test('the batch and order notes from batch settings are human facts in the brief', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
    const settings = (notes: { batch: string | null; order: string | null }) => ({
      kind: 'batch_settings',
      title: 'Synthetic manual processing',
      default_location: { mode: 'unset' },
      intent: {
        supplier: { absent: false, selection: { mode: 'unset' } },
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: false },
      },
      notes,
      drafts: [],
    })
    await edit(fixture, batchId, settings({ batch: 'Use the blue reels', order: 'Order 4471' }))
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
      const notes = async (first: Record<string, unknown>) =>
        ofKind(
          (await allPages(session, led.id, first)).flatMap((page) => page.entries),
          'setting_note',
        )
      const saved = await notes({})
      assert.deepEqual(
        saved.map((note) => [note.scope, note.text, note.source]),
        [
          ['batch', 'Use the blue reels', 'human'],
          ['order', 'Order 4471', 'human'],
        ],
      )
      assert.deepEqual(await notes({ revision: sealed.brief.revision }), [])
      // Removing a note leaves only the other.
      await edit(fixture, batchId, settings({ batch: null, order: 'Order 4471' }))
      assert.deepEqual(
        (await notes({})).map((note) => note.scope),
        ['order'],
      )
    })
  })

  test('a sealed brief keeps a group’s instruction after the ungroup; its current view leaves it out', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    // A replacement seals a brief holding both instructions.
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      row.attempt_id,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [row.attempt_id],
    )
    const job = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [row.job_id],
    )
    const receipt = (await replaceSession(
      fixture.api.pool,
      fixture.config,
      batchId,
      row.job_id,
      'sealed',
      {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: row.attempt_id,
      },
    )) as { attempt_ids: string[]; job_ids: string[] }
    receipt.attempt_ids = await receiptAttempts(fixture, receipt)
    const sealed = (await sealedInput(fixture, receipt.attempt_ids[0])).manifest
    const texts = (entries: readonly BriefEntryDto[]) =>
      ofKind(entries, 'instruction')
        .map((entry) => entry.text)
        .sort()
    assert.deepEqual(texts(inlineEntries(stageInput(sealed))), [
      'Count every reel',
      'Keep the shelf together',
    ])
    await ungroup()
    // The sealed brief is unchanged; the current view reflects the ungroup.
    const after = (await sealedInput(fixture, receipt.attempt_ids[0])).manifest
    assert.deepEqual(texts(inlineEntries(stageInput(after))), [
      'Count every reel',
      'Keep the shelf together',
    ])
    assert.deepEqual(texts((await currentBrief(fixture, batchId, sealed)).entries), [
      'Count every reel',
    ])
  })

  test('read_lot reads only its own lot, with tokens of its own attempt', async (t) => {
    const batch = await formedBatch(t)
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

  test('a replacement isn’t given a retired group’s instruction its predecessor was given but never acknowledged', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    await transaction(fixture.runner.pool, async (client) => {
      await lockInboxBatch(client, row.job_id)
      await readSessionInbox(client, row.job_id, row.attempt_id, 0n)
    })
    await ungroup()
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      row.attempt_id,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [row.attempt_id],
    )
    const job = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [row.job_id],
    )
    await replaceSession(fixture.api.pool, fixture.config, batchId, row.job_id, 'given', {
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      expected_revision: job.rows[0].revision,
      attempt_id: row.attempt_id,
    })
    // The new group inherits the pending batch instruction once. The history also retains
    // the retired group instruction already given to the previous session.
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
  })

  test('evidence and group notes keep what they are about, in the current view as read', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
    const [tray] = ofKind(inlineEntries(sealed), 'evidence')
    // The operator groups the tray and gives the group an instruction (its note), and rewrites
    // the tray's own note.
    const mediaRevision = async () =>
      (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM media_batch WHERE batch_id=$1',
          [batchId],
        )
      ).rows[0].revision
    const media = async (change: MediaEditDto['change']) =>
      editMedia(fixture.db.pool, fixture.config, batchId, randomUUID(), {
        expected_revision: await mediaRevision(),
        change,
      }) as Promise<MediaSnapshotDto>
    const grouped = await media({ kind: 'group', label: 'Shelf' })
    const group = grouped.groups[0].id
    await media({ kind: 'move', evidence_id: tray.evidence_id, group_id: group })
    await fixture.db.pool.query(
      'INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id) VALUES(gen_random_uuid(),$1,$2,1,$3,$4)',
      [batchId, group, 'Keep the shelf together', fixture.identity.actor],
    )
    await media({
      kind: 'evidence_note',
      evidence_id: tray.evidence_id,
      text: 'Counted 24 on the tray',
    })

    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
      const current = ofKind(
        (await allPages(session, led.id, {})).flatMap((page) => page.entries),
        'note',
      )
      const shelf = current.find((note) => note.text === 'Keep the shelf together')!
      assert.strictEqual(shelf.group_id, group)
      assert.strictEqual(shelf.evidence_id, null)
      const counted = current.find((note) => note.text === 'Counted 24 on the tray')!
      assert.strictEqual(counted.evidence_id, tray.evidence_id)
      assert.strictEqual(counted.group_id, null)
      assert.strictEqual(counted.subject_id, null)
      // The sealed view still has the note the session started from, with its photo.
      const sealedPages = await allPages(session, led.id, { revision: sealed.brief.revision })
      const original = ofKind(
        sealedPages.flatMap((page) => page.entries),
        'note',
      )
      assert.strictEqual(
        original.some((note) => note.text === 'Keep the shelf together'),
        false,
      )
      const first = original.find((note) => note.text.includes('16 MHz'))!
      assert.strictEqual(first.evidence_id, tray.evidence_id)
      assert.ok(sealedPages[0].newer)
    })
  })

  test('a correction keeps the reading before and after; an earlier one shows only its current reading', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const observations = (await snapshotOf(fixture, batchId)).evidence_observations!
    const ledObservation = observations.find(
      (item) => item.id === led.evidence_observation_ids![0],
    )!
    const corrected = await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: ledObservation.id,
      evidence_version_id: ledObservation.evidence_version_id,
      page: ledObservation.page,
      region: ledObservation.region,
      readings: { markings: ['LED 0603 RED', 'R'] },
    })
    // A correction made before readings were kept: migration 0039 lists the observations the
    // operator had edited then, and none of them has a kept reading.
    const crystalObservation = crystal.evidence_observation_ids![0]
    await fixture.db.pool.query(
      'UPDATE capture_evidence_observation SET operator_edited=true WHERE id=$1',
      [crystalObservation],
    )
    await fixture.db.pool.query(
      'INSERT INTO capture_evidence_observation_unkept_correction(observation_id) VALUES($1)',
      [crystalObservation],
    )

    const brief = await currentBrief(
      fixture,
      batchId,
      (await sealedInput(fixture, leadAttempt)).manifest,
    )
    const corrections = ofKind(brief.entries, 'correction')
    const kept = corrections.find((entry) => entry.observation_id === ledObservation.id)!
    assert.deepEqual(kept.before, ledObservation.readings)
    assert.deepEqual(kept.after, { markings: ['LED 0603 RED', 'R'] })
    assert.strictEqual(kept.earlier_known, true)
    assert.strictEqual(kept.actor_id, fixture.identity.actor)
    assert.strictEqual(kept.revision, corrected.revision)
    assert.ok(kept.corrected_at && !Number.isNaN(Date.parse(kept.corrected_at)))
    assert.strictEqual(kept.source, 'human')
    const earlier = corrections.find((entry) => entry.observation_id === crystalObservation)!
    assert.strictEqual(earlier.earlier_known, false)
    assert.strictEqual(earlier.before, null)
    assert.strictEqual(earlier.actor_id, null)
    // The lead's lot entry says why the lot is flagged.
    const [ledLot] = ofKind(brief.entries, 'lot').filter((entry) => entry.lot_id === led.id)
    assert.strictEqual(ledLot.reexamine, true)
    assert.deepEqual(ledLot.reexamine_reasons, [
      {
        reason: 'observation_edited',
        observation_id: ledObservation.id,
        revision: corrected.revision,
      },
    ])
    // An unchanged reading keeps nothing.
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: ledObservation.id,
      evidence_version_id: ledObservation.evidence_version_id,
      page: ledObservation.page,
      region: ledObservation.region,
      readings: { markings: ['LED 0603 RED', 'R'] },
    })
    const rows = await fixture.db.pool.query(
      'SELECT 1 FROM capture_evidence_observation_correction WHERE observation_id=$1',
      [ledObservation.id],
    )
    assert.strictEqual(rows.rowCount, 1)
  })

  test('the brief is the same for an unchanged batch, and its entries stay within their sections', async (t) => {
    const batch = await formedBatch(t)
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const manifest = stageInput((await sealedInput(batch.fixture, row.attempt_id)).manifest)
    const first: SessionBriefDto = await currentBrief(batch.fixture, batch.batchId, manifest)
    const second = await currentBrief(batch.fixture, batch.batchId, manifest)
    assert.strictEqual(canonicalRecord(first), canonicalRecord(second))
    let offset = 0
    for (const section of first.sections) {
      offset += section.count
    }
    assert.strictEqual(offset, first.entries.length)
  })

  test('a kept current view larger than the default JSON bound reads back', async (t) => {
    const batch = await formedBatch(t)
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
    const batch = await formedBatch(t)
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
