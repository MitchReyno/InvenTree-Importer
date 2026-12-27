import { useSystemClock } from '#test/support/clocks.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'

import { assert, expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'

import { randomUUID } from 'node:crypto'
import type { BriefEntryDto, MediaSnapshotDto } from '@invimport/contracts'
import { formedBatch, photoWithNote, settleMatch } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'

import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'

import {
  lockInboxBatch,
  pendingSessionInbox,
  readSessionInbox,
} from '#/agents/tools/inbox.service.ts'
import { deliverInstructions, deliverMissingInstructions } from '#/agents/instructions.service.ts'

import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

import { BRIEF_OPENING_MAX_BYTES, pageToken } from '#/processing/brief/brief-pages.service.ts'
import { MAX_PROCESSING_INPUT_BYTES } from '#/processing/limits.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { withoutRemovedMedia } from '#/processing/brief/brief-removal.service.ts'
import { openingManifest } from '#/agents/session/turn/turn-opening.service.ts'
import {
  openingText,
  queueSessionResume,
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
  type SessionDriverContext,
} from '#/agents/session/session-runner.service.ts'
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
  readBatchTakes,
  successorOf,
  largeNotes,
  requeueResearch,
  allBatchPages,
  allPages,
  recording,
  stageInputsOf,
  groupedInstructions,
  historyInstructions,
  pendingInstructions,
} from '#test/support/stage-briefs.ts'

useSystemClock()

describe('stage-briefs', () => {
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

  test('the claim checks the sealed stage pack and tool profile; a retained /6 input keeps its binding', async (t) => {
    const legacy = await formedBatch(t)
    // The switch turns on after the batch's attempts were sealed as `/6`.
    legacy.fixture.config.syntheticRoute = 'local'
    const seen: { instructions: string; tools: string[] }[] = []
    const deps = { ...legacy.deps, drivers: { 'synthetic-session/1': recording(seen) } }
    const { row } = await successorOf(legacy, 'led 0603 red', 'research')
    assert.strictEqual(
      (await sealedInput(legacy.fixture, row.attempt_id)).manifest.schema_version,
      'bench-intake-input/6',
    )
    assert.strictEqual(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const profile = await legacy.fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_profile WHERE id='synthetic-session/1'",
    )
    assert.strictEqual(seen[0].instructions, profile.rows[0].text)
    assert.strictEqual(seen[0].tools.includes('read_lot'), false)

    const stage = await formedBatch(t, { stageInputs: true })
    const stageDeps = { ...stage.deps, drivers: { 'synthetic-session/1': recording(seen) } }
    const { row: stageRow } = await successorOf(stage, 'led 0603 red', 'research')
    // A paired synthetic worker must leave this local input and its capacity for the right worker.
    const bridge = {
      ...stageDeps,
      config: { ...stageDeps.config, syntheticRoute: 'bridge' as const },
    }
    assert.strictEqual(
      await runSessionTurn(bridge, stageRow.attempt_id, new AbortController().signal),
      'queued',
    )
    assert.strictEqual(seen.length, 1)
    const untouched = await stage.fixture.db.pool.query(
      'SELECT turn_count::text, EXISTS (SELECT 1 FROM agent_slot WHERE attempt_id=$1) AS held FROM agent_session WHERE attempt_id=$1',
      [stageRow.attempt_id],
    )
    assert.deepEqual(untouched.rows, [{ turn_count: '0', held: false }])
    assert.strictEqual(
      await runSessionTurn(stageDeps, stageRow.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const pack = await stage.fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_stage_instructions WHERE profile_id='synthetic-session/1' AND stage='research'",
    )
    assert.strictEqual(seen[1].instructions, `${profile.rows[0].text}\n\n${pack.rows[0].text}`)
    assert.ok(seen[1].tools.includes('read_lot'))

    // A sealed stage pack digest that doesn't match the stored pack is refused at claim.
    const { row: images } = await successorOf(stage, 'led 0603 red', 'images')
    const input = await sealedInput(stage.fixture, images.attempt_id)
    const tampered = {
      ...stageInput(input.manifest),
      stage_instructions_sha256: await packDigest(stage.fixture, 'research'),
    }
    const bytes = Buffer.from(canonicalRecord(tampered))
    const { createHash } = await import('node:crypto')
    await stage.fixture.db.pool.query(
      'ALTER TABLE processing_input DISABLE TRIGGER processing_input_immutable',
    )
    await stage.fixture.db.pool.query(
      'UPDATE processing_input SET manifest_bytes=$2,manifest_digest=$3 WHERE id=$1',
      [input.inputId, bytes, createHash('sha256').update(bytes).digest()],
    )
    await stage.fixture.db.pool.query(
      'ALTER TABLE processing_input ENABLE TRIGGER processing_input_immutable',
    )
    await expect(
      runSessionTurn(stage.deps, images.attempt_id, new AbortController().signal),
    ).rejects.toThrow(/agent_input_invalid/)
  })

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

  test('human facts are marked human, and asked questions keep to the subject and the stage’s fields', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadAttempt } = batch
    const { lot: led, row: ledResearch } = await successorOf(batch, 'led 0603 red', 'research')
    const { lot: crystal, row: crystalResearch } = await successorOf(
      batch,
      '16 mhz crystal',
      'research',
    )
    // The synthetic Research session reads its brief, then asks one quantity question.
    assert.strictEqual(
      await runSessionTurn(deps, ledResearch.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const status = await fixture.db.pool.query<{ text: string }>(
      "SELECT payload->>'text' AS text FROM agent_session_outbox WHERE session_id=$1 AND kind='status' ORDER BY seq LIMIT 1",
      [ledResearch.attempt_id],
    )
    assert.match(status.rows[0].text, /^Read the brief at revision \d+: \d+ entries$/)
    const kept = await fixture.db.pool.query(
      'SELECT 1 FROM processing_brief_view WHERE attempt_id=$1',
      [ledResearch.attempt_id],
    )
    assert.strictEqual(kept.rowCount, 1)

    const question = await fixture.db.pool.query<{ id: string }>(
      'SELECT id FROM processing_question WHERE job_id=$1',
      [ledResearch.job_id],
    )
    const asked = (await sealedInput(fixture, ledResearch.attempt_id)).manifest
    const answer = await fixture.http(
      `/batches/${batchId}/questions/${question.rows[0].id}/answers`,
      {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: '1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: ledResearch.attempt_id,
        input_sha256: ledResearch.input_digest.toString('hex'),
        steps: [
          { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
          { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
        ],
      },
    )
    assert.strictEqual(answer.status, 200, JSON.stringify(answer.value))
    await edit(fixture, batchId, {
      kind: 'note',
      subject_id: crystal.id,
      text: 'Crystal is HC-49.',
    })

    // Examine works on quantity: it sees the question with its assumptions and the answer.
    const examine = await currentBrief(
      fixture,
      batchId,
      (await sealedInput(fixture, leadAttempt)).manifest,
    )
    const [lead] = ofKind(examine.entries, 'question')
    assert.strictEqual(lead.state, 'answered')
    assert.deepEqual(lead.fields, ['quantity'])
    assert.deepEqual(
      lead.steps.map((step) => [step.id, step.assumption]),
      [
        ['left', 'Treating the lot as one item until answered.'],
        ['packing', 'Loose in a bag.'],
      ],
    )
    const [answered] = ofKind(examine.entries, 'answer')
    assert.strictEqual(answered.source, 'human')
    assert.strictEqual(answered.actor_id, fixture.identity.actor)
    assert.deepEqual(
      answered.steps.map((step) => step.value),
      ['480 · counted', 'On a reel'],
    )
    assert.strictEqual(lead.answer_id, answered.answer_id)

    // Research doesn't work on quantity, so the question isn't in its list; the answer, a human
    // fact about its own lot, is.
    const ledBrief = await currentBrief(fixture, batchId, asked)
    assert.strictEqual(ofKind(ledBrief.entries, 'question').length, 0)
    assert.strictEqual(ofKind(ledBrief.entries, 'answer').length, 1)
    assert.strictEqual(
      ofKind(ledBrief.entries, 'note').some((note) => note.text === 'Crystal is HC-49.'),
      false,
    )
    // Another lot's brief has neither its answer nor its question, but has its own note.
    const crystalBrief = await currentBrief(
      fixture,
      batchId,
      (await sealedInput(fixture, crystalResearch.attempt_id)).manifest,
    )
    assert.strictEqual(ofKind(crystalBrief.entries, 'answer').length, 0)
    const [crystalNote] = ofKind(crystalBrief.entries, 'note').filter(
      (note) => note.subject_id === crystal.id,
    )
    assert.strictEqual(crystalNote.source, 'human')
    assert.notStrictEqual(led.id, crystal.id)
  })

  test('a legacy regroup supersedes a successor queued for a resume, and its replacement stays /6', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    fixture.config.syntheticRoute = 'local'
    const { lot: led, row: research } = await successorOf(batch, 'led 0603 red', 'research')
    assert.strictEqual(
      await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    await fixture.db.pool.query(
      `INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key)
     SELECT gen_random_uuid(),$1,COALESCE(max(seq),0)+1,'revision',$2::jsonb,'test-revision'
     FROM agent_session_inbox WHERE session_lineage_id=$1`,
      [research.job_id, JSON.stringify({ fields: ['identity'], reason: 'Revised.' })],
    )
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, research.job_id))
    // A later photo of the same reel joins the lot: the lead regroups it and republishes.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    const prior = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [research.attempt_id],
    )
    assert.strictEqual(prior.rows[0].state, 'superseded')
    const replaced = (await batch.successors(led.id)).find((row) => row.stage === 'research')!
    assert.notStrictEqual(replaced.attempt_id, research.attempt_id)
    assert.strictEqual(
      decodeSessionInput(replaced.input_bytes, replaced.input_digest).schema_version,
      'bench-intake-input/6',
    )
  })

  test('a turn’s settlement waits for an ungroup holding the batch and doesn’t requeue for its withdrawal', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = async () =>
      (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM media_batch WHERE batch_id=$1',
          [batchId],
        )
      ).rows[0].revision
    const grouped = (await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: await revision(),
      change: { kind: 'group', label: 'Shelf' },
    })) as MediaSnapshotDto
    const group = grouped.groups[0].id
    const holder = await fixture.db.pool.connect()
    let locked!: () => void
    const holding = new Promise<void>((resolve) => {
      locked = resolve
    })
    // As the turn ends, a group instruction arrives and an ungroup holding the batch withdraws it.
    const racing = {
      ...deps,
      drivers: {
        'synthetic-session/1': async (
          turn: Parameters<SessionDriver>[0],
          context: SessionDriverContext,
        ) => {
          await syntheticSessionDriver(turn, context)
          await fixture.db.pool.query(
            `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
           VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3)`,
            [batchId, group, fixture.identity.actor],
          )
          await deliverInstructions(fixture.api.pool, fixture.config, batchId)
          await holder.query('BEGIN')
          await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [batchId])
          await holder.query(
            `INSERT INTO agent_session_inbox_withdrawal(item_id)
           SELECT id FROM agent_session_inbox WHERE session_lineage_id=$1 AND payload->>'group_id'=$2`,
            [row.job_id, group],
          )
          locked()
        },
      },
    }
    // Released in the test, not an after hook: those run in order, the fixture's dispose first.
    try {
      const turn = runSessionTurn(racing, row.attempt_id, new AbortController().signal)
      // Settlement must wait on the batch row; without that it would requeue for the item.
      await holding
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
        assert.ok(tries < 200, 'settlement never waited on the batch')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query('COMMIT')
      assert.notStrictEqual(await turn, 'queued')
      const state = await fixture.db.pool.query<{ session_state: string }>(
        'SELECT session_state FROM agent_session WHERE attempt_id=$1',
        [row.attempt_id],
      )
      assert.notStrictEqual(state.rows[0].session_state, 'queued')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
  })

  test('a replacement seals its brief with the questions it supersedes as superseded', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    // Research asks an identity question, then fails.
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
      const asked = await call(session, 'ask', {
        schema_version: 'bench-intake-question/2',
        subject_id: led.id,
        reason: 'The maker’s mark is worn.',
        fields: ['identity'],
        steps: [
          {
            id: 'maker',
            prompt: 'Who made it?',
            assumption: 'Treating it as Kingbright.',
            answer: { kind: 'text' },
          },
        ],
      })
      assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    })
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
      'r',
      {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: row.attempt_id,
      },
    )) as { attempt_ids: string[]; job_ids: string[] }
    receipt.attempt_ids = await receiptAttempts(fixture, receipt)
    const replaced = stageInput((await sealedInput(fixture, receipt.attempt_ids[0])).manifest)
    const [question] = ofKind(
      replaced.brief.pages.flatMap((page) => page.entries ?? []),
      'question',
    )
    assert.strictEqual(question.title, 'Who made it?')
    assert.strictEqual(question.state, 'superseded')
    const processing = (await fixture.http(`/batches/${batchId}/processing`)).value as {
      jobs: { id: string; questions: { state: string }[] }[]
    }
    const research = processing.jobs.find((item) => item.id === row.job_id)!
    assert.deepEqual(
      research.questions.map((item) => item.state),
      ['superseded'],
    )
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

  test('a same-item mark flags its lot with that reason and is not a reading correction', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    // A later photo of the same reel joins the LED lot, so it has two observations.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    const led = await batch.lot('led 0603 red')
    const [first, second] = led.evidence_observation_ids!
    assert.ok(first && second)
    const marked = await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: first,
    })
    const cleared = await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: null,
    })
    await withClients(async (open) => {
      const lead = await open(deps.toolUrl, await running(fixture, leadAttempt))
      const pages = await allBatchPages(lead)
      const entries = pages.flatMap((page) => page.entries)
      const [lot] = ofKind(entries, 'lot').filter((entry) => entry.lot_id === led.id)
      assert.strictEqual(lot.reexamine, true)
      assert.deepEqual(
        lot.reexamine_reasons.map((reason) => [reason.reason, reason.revision]),
        [
          ['same_item_changed', marked.revision],
          ['same_item_changed', cleared.revision],
        ],
      )
      // Neither observation's reading changed, so neither reads as a correction.
      const corrected = ofKind(entries, 'correction').map((entry) => entry.observation_id)
      assert.strictEqual(corrected.includes(first), false)
      assert.strictEqual(corrected.includes(second), false)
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

  test('Start before a lead follows the configuration on both synthetic routes', async (t) => {
    const { processingFixture } = await import('#test/support/processing.ts')
    for (const route of ['local', 'bridge'] as const) {
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      testCleanup(t).after(() => fixture.dispose())
      // The bridge route never has the switch: its worker refuses it, so it keeps `/6`.
      if (route === 'local') {
        fixture.config.syntheticRoute = 'local'
      }
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id],
        stages: ['research', 'images', 'inventory'],
      })
      if (route === 'local') {
        // A `/7` batch has no Inventory session, and its lots start only through Match: a lot Match
        // hasn't searched starts nothing until Check again asks about it.
        assert.strictEqual(started.status, 409, JSON.stringify(started.value))
        assert.strictEqual((started.value as { code?: string }).code, 'match_waiting')
        await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [capture.packetA.id] })
        await settleMatch(fixture)
        const match = (await fixture.http(`/batches/${batchId}/match`)).value as {
          questions: { id: string; revision: string; lot_id: string; kind: string }[]
        }
        const asked = match.questions.find((question) => question.lot_id === capture.packetA.id)!
        assert.strictEqual(asked.kind, 'unresolved')
        const decided = await fixture.http(
          `/batches/${batchId}/match/questions/${asked.id}/answers`,
          {
            expected_question_revision: asked.revision,
            steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
          },
        )
        assert.strictEqual(decided.status, 200, JSON.stringify(decided.value))
        const ids = (
          await fixture.db.pool.query<{ id: string }>(
            `SELECT a.id FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
           WHERE j.subject_id=$1 ORDER BY j.stage`,
            [capture.packetA.id],
          )
        ).rows.map((row) => row.id)
        assert.deepEqual(await stageInputsOf(fixture, ids), [
          ['images', 'bench-intake-input/7'],
          ['research', 'bench-intake-input/7'],
        ])
        const inventoryOnly = await fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
          subject_ids: [capture.packetA.id],
          stages: ['inventory'],
        })
        assert.strictEqual(inventoryOnly.status, 422)
      } else {
        // Today's Start: Inventory waits for current Research and Images.
        assert.strictEqual(started.status, 409)
        assert.strictEqual((started.value as { code?: string }).code, 'inventory_waiting')
        const research = await fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: capture.batch.revision,
          subject_ids: [capture.packetA.id],
          stages: ['research', 'images'],
        })
        assert.strictEqual(research.status, 202, JSON.stringify(research.value))
        const ids = await receiptAttempts(fixture, research.value)
        assert.deepEqual(await stageInputsOf(fixture, ids), [
          ['images', 'bench-intake-input/6'],
          ['research', 'bench-intake-input/6'],
        ])
      }
    }
  })

  test('ungrouping withdraws a group’s unread instruction from /7 sessions and replacements skip it', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
    await ungroup()
    // Withdrawn: not given, and it wakes nothing.
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    const pending = await transaction(fixture.runner.pool, (client) =>
      pendingSessionInbox(client, row.job_id, row.attempt_id),
    )
    assert.strictEqual(pending, 1)
    // The relay sweep doesn't give it back, and the history doesn't show it.
    await deliverMissingInstructions(fixture.runner.pool, fixture.config)
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), ['Count every reel'])

    // A replacement starts a new conversation without it, and its brief leaves it out too.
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
      'r',
      {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: row.attempt_id,
      },
    )) as { attempt_ids: string[]; job_ids: string[] }
    receipt.attempt_ids = await receiptAttempts(fixture, receipt)
    // The new group inherits exactly one unread copy on the lot's lineage.
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    const replaced = stageInput((await sealedInput(fixture, receipt.attempt_ids[0])).manifest)
    assert.deepEqual(
      ofKind(inlineEntries(replaced), 'instruction').map((entry) => entry.text),
      ['Count every reel'],
    )
  })

  test('evidence removed after sealing reaches neither the opening, a sealed page nor a kept view', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId } = batch
    const { lot, row } = await successorOf(batch, 'led 0603 red', 'research')
    const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
    const entries = inlineEntries(sealed)
    const shown = ofKind(entries, 'evidence')[0]
    assert.ok(shown, 'the sealed brief lists the lot’s evidence')
    // Every id of the item a session could see: the item, its versions, notes and observations.
    const versions = ofKind(entries, 'evidence')
      .filter((entry) => entry.evidence_id === shown.evidence_id)
      .map((entry) => entry.version_id)
    const observations = ofKind(entries, 'observation')
      .filter((entry) => versions.includes(entry.observation.evidence_version_id))
      .map((entry) => entry.observation.id)
    const notes = ofKind(entries, 'note')
      .filter((entry) => entry.evidence_id === shown.evidence_id)
      .map((entry) => entry.note_id)
    const ids = [shown.evidence_id, ...versions, ...observations, ...notes]
    assert.ok(observations.length > 0, 'the sealed brief has observations on it')
    const mentions = (value: unknown) => {
      const text = JSON.stringify(value)
      return ids.filter((id) => text.includes(id))
    }
    assert.deepEqual(mentions(entries).sort(), [...ids].sort())

    // A current view read before the removal, kept for the attempt.
    let kept = ''
    await withClients(async (open) => {
      const session = await open(deps.toolUrl, await running(fixture, row.attempt_id))
      const read = await call(session, 'read_lot', { lot_id: lot.id })
      assert.strictEqual(read.ok, true, JSON.stringify(read))
      kept = read.brief!.sha256
    })

    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [shown.evidence_id] },
    })

    // The opening a first turn is given leaves it out (a claim renders it from this input).
    const manifest = (await sealedInput(fixture, row.attempt_id)).manifest
    const opening = openingText(
      await transaction(fixture.runner.pool, (client) => openingManifest(client, manifest)),
      0,
      false,
      row.attempt_id,
    )
    assert.ok(opening.includes('"brief"'))
    assert.deepEqual(mentions(opening), [])

    // So do the sealed brief's pages, read by revision, and the view kept before the removal.
    const token = await running(fixture, row.attempt_id)
    await withClients(async (open) => {
      const session = await open(deps.toolUrl, token)
      const pages = await allPages(session, lot.id, { revision: sealed.brief.revision })
      assert.ok(pages.every((page) => page.view === 'sealed'))
      assert.deepEqual(mentions(pages.flatMap((page) => page.entries)), [])
      const again = await call(session, 'read_lot', {
        lot_id: lot.id,
        page_token: pageToken({
          attemptId: row.attempt_id,
          view: 'current',
          digest: kept,
          page: 1,
        }),
      })
      assert.strictEqual(again.ok, true, JSON.stringify(again))
      assert.strictEqual(again.brief!.sha256, kept)
      assert.deepEqual(mentions(again.brief!.entries), [])
    })
  })

  test('an instruction given to a /7 session before the ungroup isn’t withdrawn, though not yet acknowledged', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    // `read_inbox` returns both; the session acknowledges them only on its next read.
    const given = await transaction(fixture.runner.pool, async (client) => {
      await lockInboxBatch(client, row.job_id)
      return (await readSessionInbox(client, row.job_id, row.attempt_id, 0n)).items
    })
    assert.deepEqual(
      given
        .filter((item) => item.kind === 'instruction')
        .map((item) => (item.payload as { text: string }).text)
        .sort(),
      ['Count every reel', 'Keep the shelf together'],
    )
    await ungroup()
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
    assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
  })

  test('an Examine brief served after a removal keeps the lot and its other observations, without links to the removed one', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    // The lead's brief as a current view would be kept now, with the lots it formed.
    const { entries } = await currentBrief(
      fixture,
      batchId,
      (await sealedInput(fixture, leadAttempt)).manifest,
    )
    const lot = ofKind(entries, 'lot').find((entry) => entry.observation_ids.length > 0)
    assert.ok(lot, 'the Examine brief has a lot with observations')
    const gone = ofKind(entries, 'observation').find((entry) =>
      lot.observation_ids.includes(entry.observation.id),
    )!
    const evidence = ofKind(entries, 'evidence').find(
      (entry) => entry.version_id === gone.observation.evidence_version_id,
    )!
    // Another photo's observation of the same item, as an operator would mark it.
    const other = {
      kind: 'observation' as const,
      observation: {
        ...gone.observation,
        id: randomUUID(),
        evidence_version_id: randomUUID(),
        same_item_as: gone.observation.id,
      },
    }
    const lotEntry = { ...lot, observation_ids: [...lot.observation_ids, other.observation.id] }

    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [evidence.evidence_id] },
    })

    const served = await transaction(fixture.runner.pool, (client) =>
      withoutRemovedMedia(client, batchId, [lotEntry, gone, other, evidence]),
    )
    const servedLot = ofKind(served, 'lot')[0]
    assert.ok(servedLot, 'the lot is still served')
    assert.strictEqual(servedLot.observation_ids.includes(gone.observation.id), false)
    assert.ok(servedLot.observation_ids.includes(other.observation.id))
    const observations = ofKind(served, 'observation')
    assert.deepEqual(
      observations.map((entry) => entry.observation.id),
      [other.observation.id],
    )
    assert.strictEqual(observations[0].observation.same_item_as, undefined)
    assert.strictEqual(ofKind(served, 'evidence').length, 0)
    assert.strictEqual(JSON.stringify(served).includes(gone.observation.id), false)
  })

  test('a /6 session keeps a retired group’s instruction', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    await ungroup()
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
    const withdrawn = await fixture.db.pool.query('SELECT 1 FROM agent_session_inbox_withdrawal')
    assert.strictEqual(withdrawn.rowCount, 0)
  })

  test('a lot flagged many times lists its latest reasons and counts the rest; pages still read', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const observation = led.evidence_observation_ids![0]
    const revision = (await snapshotOf(fixture, batchId)).revision
    await fixture.db.pool.query('UPDATE capture_lot SET reexamine=true WHERE id=$1', [led.id])
    await fixture.db.pool.query(
      `INSERT INTO capture_lot_reexamine(id,batch_id,lot_id,revision,event,observation_id)
     SELECT gen_random_uuid(),$1,$2,$3,'observation_edited',$4 FROM generate_series(1,1100)`,
      [batchId, led.id, revision, observation],
    )
    const sealed = stageInput((await sealedInput(fixture, leadAttempt)).manifest)
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(fixture, leadAttempt))
      const [lot] = ofKind(
        (await allBatchPages(lead)).flatMap((page) => page.entries),
        'lot',
      ).filter((entry) => entry.lot_id === led.id)
      assert.strictEqual(lot.reexamine_reasons.length, 100)
      assert.strictEqual(lot.reexamine_reasons_omitted, 1000)
      const sealedPage = await call(lead, 'read_batch', { revision: sealed.brief.revision })
      assert.strictEqual(sealedPage.ok, true, JSON.stringify(sealedPage))
    })
  })

  test('replacement follows the lead’s sealed version, not the configuration', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    fixture.config.syntheticRoute = 'local'
    const { row } = await successorOf(batch, 'led 0603 red', 'images')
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
    const receipt = await replaceSession(
      fixture.api.pool,
      fixture.config,
      batchId,
      row.job_id,
      'r',
      {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: row.attempt_id,
      },
    )
    const replaced = await sealedInput(fixture, (await receiptAttempts(fixture, receipt))[0])
    assert.strictEqual(replaced.manifest.schema_version, 'bench-intake-input/6')
  })

  test('on the synthetic bridge, a /7 lead’s batch seals no new /7 input', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await batch.lot('led 0603 red')
    fixture.config.syntheticRoute = 'bridge'
    const started = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      subject_ids: [led.id],
      stages: ['research'],
    })
    assert.strictEqual(started.status, 422)
    assert.strictEqual((started.value as { code: string }).code, 'unsupported_processing_profile')
  })

  test('a profile that can’t run a /7 lead’s pipeline is refused before its provider settings', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await batch.lot('led 0603 red')
    fixture.config.syntheticRoute = 'bridge'
    fixture.config.profileId = 'native-agent/2'
    const started = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      subject_ids: [led.id],
      stages: ['research'],
    })
    assert.strictEqual(started.status, 422)
    assert.strictEqual((started.value as { code: string }).code, 'unsupported_processing_profile')
  })
})
