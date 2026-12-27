import {
  stageInput,
  successorOf,
  sealedInput,
  ofKind,
  currentBrief,
  snapshotOf,
  edit,
  running,
  call,
  withClients,
  largeNotes,
  requeueResearch,
  allBatchPages,
  allPages,
  inlineEntries,
  packDigest,
  SHARED,
  groupedInstructions,
} from '#test/support/stage-briefs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type {
  BriefEntryDto,
  MediaEditDto,
  MediaSnapshotDto,
  SessionBriefDto,
} from '@invimport/contracts'
import { formedBatch, photoWithNote } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { assembleBrief } from './brief.service.ts'
import { briefScope } from '#/processing/session-input.ts'
import { attemptInput, observe, CATALOGUE } from '#test/support/stage-profile.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { BRIEF_OPENING_MAX_BYTES } from './brief-pages.service.ts'
import { MAX_PROCESSING_INPUT_BYTES } from '#/processing/limits.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import {
  openingText,
  queueSessionResume,
  runSessionTurn,
} from '#/agents/session/session-runner.service.ts'
import { randomUUID } from 'node:crypto'
import { editMedia } from '#/media/edit.service.ts'
import { canonicalRecord } from '@invimport/contracts/json'

useSystemClock()

describe('the vocabulary a brief seals', () => {
  test('a Research brief seals the vocabulary; Examine and Images briefs have no such section', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      beforeExamine: async (fixture, batchId) => {
        await observe(fixture, batchId, CATALOGUE)
      },
    })
    const { fixture, batchId, leadAttempt } = batch
    const sealedEntries = async (attemptId: string) => {
      const manifest = stageInput((await attemptInput(fixture, attemptId)).manifest)
      return manifest.brief.pages.flatMap((page) => page.entries ?? [])
    }
    const labels = (entries: readonly BriefEntryDto[]) =>
      entries
        .filter((entry) => entry.kind === 'vocabulary')
        .map((entry) => (entry as { label: string }).label)
        .sort()
    const { row: research } = await successorOf(batch, 'led 0603 red', 'research')
    const { row: images } = await successorOf(batch, 'led 0603 red', 'images')
    const sealed = stageInput((await attemptInput(fixture, research.attempt_id)).manifest)
    assert.strictEqual(
      sealed.brief.sections.find((section) => section.name === 'vocabulary')!.count,
      4,
    )
    assert.deepEqual(labels(await sealedEntries(research.attempt_id)), [
      'Diodes',
      'Diodes Incorporated',
      'Diodes: Forward Voltage',
      'Forward Voltage',
    ])
    for (const attemptId of [leadAttempt, images.attempt_id]) {
      assert.deepEqual(labels(await sealedEntries(attemptId)), [])
    }

    // A record observed after sealing reaches the current view, not the sealed brief.
    await observe(fixture, batchId, [
      { model: 'category', pk: '13', label: 'Rectifiers', mapping: { kind: 'category' } },
    ])
    const current = await transaction(fixture.runner.pool, async (client) => {
      const capture = await captureInTransaction(client, fixture.config, batchId)
      return assembleBrief(client, fixture.config, capture.snapshot, briefScope(sealed))
    })
    assert.ok(labels(current.entries).includes('Rectifiers'))
    assert.strictEqual(
      labels(await sealedEntries(research.attempt_id)).includes('Rectifiers'),
      false,
    )
  })

  describe('what a brief seals', () => {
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
  })

  describe('human facts, questions and corrections in a brief', () => {
    test('under the switch the lead and its successors seal briefs with their stages’ sections', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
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

    test('a question its job has moved past reads as superseded in the brief', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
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

    test('an operator’s exclusion is a human lot edit with its own id', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const { lot: crystal, row } = await successorOf(batch, '16 mhz crystal', 'research')
      const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
      assert.strictEqual(ofKind(inlineEntries(sealed), 'lot_edit').length, 0)
      await edit(fixture, batchId, {
        kind: 'lot_exclusion',
        lot_id: crystal.id,
        reason: 'Not ours',
      })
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

    test('the batch and order notes from batch settings are human facts in the brief', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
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
      const batch = await formedBatch(t, { stageInputs: true })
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

    test('evidence and group notes keep what they are about, in the current view as read', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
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
      const batch = await formedBatch(t, { stageInputs: true })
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
      const batch = await formedBatch(t, { stageInputs: true })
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
  })
})
