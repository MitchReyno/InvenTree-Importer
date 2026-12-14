import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { randomUUID } from 'node:crypto'
import type {
  BriefEntryDto,
  MediaEditDto,
  MediaSnapshotDto,
  CaptureSnapshotDto,
  ProcessingInputV7Dto,
  SessionBriefDto,
  SessionBriefPageDto,
  SessionInputDto,
} from '@invimport/contracts'
import {
  formedBatch,
  photoWithNote,
  settleMatch,
  type Fixture,
} from '#test/support/lot-pipeline.ts'
import { landingAfterQuery, PLAN_READ } from '#test/support/landing.ts'
import { send } from '#test/support/continuation.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import { editMedia } from '#/media/edit.ts'
import { grantMedia } from '#/media/grants.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.ts'
import { issueSessionCapability, resolveSessionCapability } from '#/agents/tools/capability.ts'
import { lockInboxBatch, pendingSessionInbox, readSessionInbox } from '#/agents/tools/inbox.ts'
import { deliverInstructions, deliverMissingInstructions } from '#/agents/instructions.ts'
import { readBriefPage, retainBriefView, stagePrincipal } from '#/agents/tools/brief-read.ts'
import { triggerExamine } from '#/processing/examine-trigger.ts'
import { decodeSessionInput, briefScope } from '#/processing/session-input.ts'
import { assembleBrief } from '#/processing/brief.ts'
import {
  BRIEF_OPENING_MAX_BYTES,
  BRIEF_VIEWS_PER_ATTEMPT,
  briefDigest,
  keepCurrentView,
  keptCurrentView,
  pageToken,
} from '#/processing/brief-pages.ts'
import { MAX_PROCESSING_SNAPSHOT_BYTES } from '#/processing/limits.ts'
import { replaceSession } from '#/processing/session-replacement.ts'
import { withoutRemovedMedia } from '#/processing/brief-removal.ts'
import {
  closeWithin,
  openingManifest,
  openingText,
  queueSessionResume,
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
  type SessionDriverContext,
} from '#/agents/session/session-runner.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import { describe } from 'node:test'

describe('stage-briefs', () => {
  type Batch = Awaited<ReturnType<typeof formedBatch>>

  interface ToolResult {
    ok: boolean
    error?: string
    revision?: string
    brief?: SessionBriefPageDto
    batch?: { revision: string }
  }

  async function sealedInput(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{
      id: string
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT i.id,i.manifest_bytes,i.manifest_digest FROM processing_attempt a
     JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
      [attemptId],
    )
    const row = rows.rows[0]
    return {
      inputId: row.id,
      bytes: row.manifest_bytes,
      manifest: decodeSessionInput(row.manifest_bytes, row.manifest_digest),
    }
  }

  function stageInput(manifest: SessionInputDto): ProcessingInputV7Dto {
    assert.equal(manifest.schema_version, 'bench-intake-input/7')
    return manifest as ProcessingInputV7Dto
  }

  /** Every entry of a sealed brief whose pages are all in its manifest. */
  function inlineEntries(manifest: ProcessingInputV7Dto) {
    return manifest.brief.pages.flatMap((page) => {
      assert.ok(page.entries, `page ${page.index} is in the manifest`)
      return page.entries
    })
  }

  function ofKind<K extends BriefEntryDto['kind']>(entries: readonly BriefEntryDto[], kind: K) {
    return entries.filter(
      (entry): entry is Extract<BriefEntryDto, { kind: K }> => entry.kind === kind,
    )
  }

  async function packDigest(fixture: Fixture, stage: string) {
    const rows = await fixture.db.pool.query<{ digest: string }>(
      `SELECT encode(instruction_digest,'hex') AS digest FROM processing_stage_instructions
     WHERE profile_id='synthetic-session/1' AND stage=$1`,
      [stage],
    )
    return rows.rows[0].digest
  }

  /** The session's brief as it would be read now, assembled on the runner's connection. */
  async function currentBrief(fixture: Fixture, batchId: string, manifest: SessionInputDto) {
    return transaction(fixture.runner.pool, async (client) => {
      const capture = await captureInTransaction(client, fixture.config, batchId)
      return assembleBrief(client, fixture.config, capture.snapshot, briefScope(manifest))
    })
  }

  async function snapshotOf(fixture: Fixture, batchId: string) {
    return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  }

  async function edit(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
    const before = await snapshotOf(fixture, batchId)
    const response = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change,
    })
    assert.equal(response.status, 200, JSON.stringify(response.value))
    return response.value as CaptureSnapshotDto
  }

  /** Puts a queued or settled session in a running turn and returns its capability. */
  async function running(fixture: Fixture, attemptId: string) {
    await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
      attemptId,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='running' WHERE attempt_id=$1",
      [attemptId],
    )
    return transaction(fixture.runner.pool, (client) => issueSessionCapability(client, attemptId))
  }

  async function connect(url: string, token: string) {
    const client = new Client({ name: 'stage-briefs-test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    )
    return client
  }

  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args })
    return result.structuredContent as unknown as ToolResult
  }

  async function toolNames(client: Client) {
    return (await client.listTools()).tools.map((tool) => tool.name).sort()
  }

  /**
   * Opens MCP clients for the test body and closes them before the fixtures go, so the tool
   * server's close never waits on an open connection.
   */
  async function withClients(
    work: (open: (url: string, token: string) => Promise<Client>) => Promise<void>,
  ) {
    const clients: Client[] = []
    try {
      await work(async (url, token) => {
        const client = await connect(url, token)
        clients.push(client)
        return client
      })
    } finally {
      await Promise.all(clients.map((client) => closeWithin(client, 5_000)))
    }
  }

  /** Whether the session's read_batch accepts an argument, from the schema it is offered. */
  async function readBatchTakes(client: Client, argument: string) {
    const tool = (await client.listTools()).tools.find((item) => item.name === 'read_batch')!
    const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties
    return Object.hasOwn(properties ?? {}, argument)
  }

  async function successorOf(batch: Batch, label: string, stage: 'research' | 'images') {
    const lot = await batch.lot(label)
    const row = (await batch.successors(lot.id)).find((item) => item.stage === stage)!
    return { lot, row }
  }

  const SHARED = ['batch', 'human', 'asked', 'evidence', 'match']

  test('under the switch the lead and its successors seal briefs with their stages’ sections', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, leadAttempt } = batch
    const lead = stageInput((await sealedInput(fixture, leadAttempt)).manifest)
    assert.equal(lead.tool_profile_version, 'native-session-stage-tools/1')
    assert.equal(lead.stage_instructions_sha256, await packDigest(fixture, 'examine'))
    assert.deepEqual(
      lead.brief.sections.map((section) => section.name),
      [...SHARED, 'observations', 'lots', 'parts'],
    )

    const { lot: led, row: researchRow } = await successorOf(batch, 'led 0603 red', 'research')
    const { row: imagesRow } = await successorOf(batch, 'led 0603 red', 'images')
    const crystal = await batch.lot('16 mhz crystal')
    const research = stageInput((await sealedInput(fixture, researchRow.attempt_id)).manifest)
    const images = stageInput((await sealedInput(fixture, imagesRow.attempt_id)).manifest)
    assert.equal(research.stage_instructions_sha256, await packDigest(fixture, 'research'))
    assert.equal(images.stage_instructions_sha256, await packDigest(fixture, 'images'))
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
    assert.equal(batchEntry.title, 'Synthetic manual processing')
    const identities = ofKind(entries, 'identity')
    assert.deepEqual(
      identities.map((entry) => entry.proposal_id),
      research.pinned_proposal_ids,
    )
    // Each identity carries the proposal as Examine published it, not only its id.
    assert.equal(identities[0].proposal.summary, 'Identity from the label: led 0603 red.')
    assert.equal(identities[0].proposal.schema_version, 'examine-identity/1')
    assert.deepEqual(identities[0].proposal.relies_on.fields, ['markings', 'identity'])
    const [note] = ofKind(entries, 'note').filter((entry) => entry.text.includes('16 MHz'))
    assert.equal(note.source, 'human')
    // An evidence note says which photo it is about.
    const [tray] = ofKind(entries, 'evidence')
    assert.equal(note.evidence_id, tray.evidence_id)
    assert.equal(note.subject_id, null)
    const own = ofKind(entries, 'observation').map((entry) => entry.observation.id)
    assert.deepEqual(own, led.evidence_observation_ids)
    // The photo lists the regions both lots were read from, each with its lot.
    const [photo] = ofKind(entries, 'evidence')
    assert.equal(photo.label, 'Tray')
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
    assert.equal(ofKind(inlineEntries(images), 'identity').length, 0)
    // The lead was sealed before it had read anything; its current brief carries every
    // observation with its full readings, and every lot.
    assert.equal(ofKind(inlineEntries(lead), 'observation').length, 0)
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
    assert.equal(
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
    assert.equal(kept.rowCount, 1)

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
    assert.equal(answer.status, 200, JSON.stringify(answer.value))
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
    assert.equal(lead.state, 'answered')
    assert.deepEqual(lead.fields, ['quantity'])
    assert.deepEqual(
      lead.steps.map((step) => [step.id, step.assumption]),
      [
        ['left', 'Treating the lot as one item until answered.'],
        ['packing', 'Loose in a bag.'],
      ],
    )
    const [answered] = ofKind(examine.entries, 'answer')
    assert.equal(answered.source, 'human')
    assert.equal(answered.actor_id, fixture.identity.actor)
    assert.deepEqual(
      answered.steps.map((step) => step.value),
      ['480 · counted', 'On a reel'],
    )
    assert.equal(lead.answer_id, answered.answer_id)

    // Research doesn't work on quantity, so the question isn't in its list; the answer, a human
    // fact about its own lot, is.
    const ledBrief = await currentBrief(fixture, batchId, asked)
    assert.equal(ofKind(ledBrief.entries, 'question').length, 0)
    assert.equal(ofKind(ledBrief.entries, 'answer').length, 1)
    assert.equal(
      ofKind(ledBrief.entries, 'note').some((note) => note.text === 'Crystal is HC-49.'),
      false,
    )
    // Another lot's brief has neither its answer nor its question, but has its own note.
    const crystalBrief = await currentBrief(
      fixture,
      batchId,
      (await sealedInput(fixture, crystalResearch.attempt_id)).manifest,
    )
    assert.equal(ofKind(crystalBrief.entries, 'answer').length, 0)
    const [crystalNote] = ofKind(crystalBrief.entries, 'note').filter(
      (note) => note.subject_id === crystal.id,
    )
    assert.equal(crystalNote.source, 'human')
    assert.notEqual(led.id, crystal.id)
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
    assert.equal(kept.earlier_known, true)
    assert.equal(kept.actor_id, fixture.identity.actor)
    assert.equal(kept.revision, corrected.revision)
    assert.ok(kept.corrected_at && !Number.isNaN(Date.parse(kept.corrected_at)))
    assert.equal(kept.source, 'human')
    const earlier = corrections.find((entry) => entry.observation_id === crystalObservation)!
    assert.equal(earlier.earlier_known, false)
    assert.equal(earlier.before, null)
    assert.equal(earlier.actor_id, null)
    // The lead's lot entry says why the lot is flagged.
    const [ledLot] = ofKind(brief.entries, 'lot').filter((entry) => entry.lot_id === led.id)
    assert.equal(ledLot.reexamine, true)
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
    assert.equal(rows.rowCount, 1)
  })

  test('read_batch gives a /7 lead its brief with full readings; earlier leads keep their view', async (t) => {
    const stage = await formedBatch(t, { stageInputs: true })
    const legacy = await formedBatch(t)
    await edit(stage.fixture, stage.batchId, { kind: 'add_part', label: 'Crystal Part' })
    await withClients(async (open) => {
      const lead = await open(stage.deps.toolUrl, await running(stage.fixture, stage.leadAttempt))
      assert.equal((await toolNames(lead)).includes('read_lot'), false)
      assert.ok(await readBatchTakes(lead, 'page_token'))
      const read = await call(lead, 'read_batch', {})
      assert.equal(read.ok, true, JSON.stringify(read))
      assert.equal(read.brief!.view, 'current')
      assert.equal(read.revision, (await snapshotOf(stage.fixture, stage.batchId)).revision)
      // The lead sees the batch's Parts, which a lot may share.
      const [part] = ofKind(read.brief!.entries, 'part')
      assert.equal(part.label, 'Crystal Part')
      const observations = ofKind(read.brief!.entries, 'observation')
      assert.deepEqual(observations.map((entry) => entry.observation.readings.markings).sort(), [
        ['16 MHz crystal'],
        ['LED 0603 red'],
      ])
      // A page of an older brief gives its own revision as the base for writes, and says a newer
      // one exists.
      const sealed = stageInput((await sealedInput(stage.fixture, stage.leadAttempt)).manifest)
      const old = await call(lead, 'read_batch', { revision: sealed.brief.revision })
      assert.equal(old.revision, sealed.brief.revision)
      assert.deepEqual(old.brief!.newer, { revision: read.revision })

      const legacyLead = await open(
        legacy.deps.toolUrl,
        await running(legacy.fixture, legacy.leadAttempt),
      )
      const view = await call(legacyLead, 'read_batch', {})
      assert.equal(view.ok, true)
      assert.equal(view.brief, undefined)
      assert.equal(
        view.batch!.revision,
        (await snapshotOf(legacy.fixture, legacy.batchId)).revision,
      )
      // An earlier lead keeps its read_batch as it was: no arguments.
      assert.equal(await readBatchTakes(legacyLead, 'page_token'), false)
      assert.equal(
        (await call(legacyLead, 'read_batch', { page_token: 'abc' })).error,
        'validation_failed',
      )
      const { row } = await successorOf(legacy, 'led 0603 red', 'research')
      const legacyResearch = await open(
        legacy.deps.toolUrl,
        await running(legacy.fixture, row.attempt_id),
      )
      assert.equal((await toolNames(legacyResearch)).includes('read_lot'), false)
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
      assert.equal(
        (await call(session, 'read_lot', { lot_id: crystal.id })).error,
        'tool_not_allowed',
      )
      const own = await call(session, 'read_lot', { lot_id: led.id })
      assert.equal(own.ok, true, JSON.stringify(own))
      const theirs = await call(other, 'read_lot', { lot_id: crystal.id })
      assert.equal(theirs.ok, true)
      // A token names its attempt's view; another session's token or a made-up one is refused.
      const token = Buffer.from(
        canonicalRecord({
          attemptId: crystalRow.attempt_id,
          view: 'current',
          digest: theirs.brief!.sha256,
          page: 1,
        }),
      ).toString('base64url')
      assert.equal(
        (await call(session, 'read_lot', { lot_id: led.id, page_token: token })).error,
        'validation_failed',
      )
      assert.equal(
        (await call(session, 'read_lot', { lot_id: led.id, page_token: 'abc' })).error,
        'validation_failed',
      )
      assert.equal(
        (await call(session, 'read_lot', { lot_id: led.id, revision: '999999' })).error,
        'brief_revision_unavailable',
      )
    })
  })

  /** Eight 16 KB batch notes: a brief over two pages per 32 KiB and past the manifest cap. */
  async function largeNotes(fixture: Fixture, batchId: string) {
    for (let index = 0; index < 8; index += 1) {
      await edit(fixture, batchId, {
        kind: 'note',
        subject_id: null,
        text: `${index}:${'é'.repeat(8000)}`,
      })
    }
  }

  async function requeueResearch(fixture: Fixture, batchId: string, lotId: string) {
    const started = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      subject_ids: [lotId],
      stages: ['research'],
    })
    assert.equal(started.status, 202, JSON.stringify(started.value))
    return (await receiptAttempts(fixture, started.value))[0]
  }

  /** Every page of a `/7` lead's current brief, through read_batch. */
  async function allBatchPages(session: Client): Promise<SessionBriefPageDto[]> {
    const pages: SessionBriefPageDto[] = []
    let args: Record<string, unknown> = {}
    for (;;) {
      const read = await call(session, 'read_batch', args)
      assert.equal(read.ok, true, JSON.stringify(read))
      pages.push(read.brief!)
      if (!read.brief!.next_page_token) {
        return pages
      }
      args = { page_token: read.brief!.next_page_token }
    }
  }

  async function allPages(
    session: Client,
    lotId: string,
    first: Record<string, unknown>,
  ): Promise<SessionBriefPageDto[]> {
    const pages: SessionBriefPageDto[] = []
    let args: Record<string, unknown> = { lot_id: lotId, ...first }
    for (;;) {
      const read = await call(session, 'read_lot', args)
      assert.equal(read.ok, true, JSON.stringify(read))
      pages.push(read.brief!)
      if (!read.brief!.next_page_token) {
        return pages
      }
      args = { lot_id: lotId, page_token: read.brief!.next_page_token }
    }
  }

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
    assert.ok(sealed.bytes.length <= MAX_PROCESSING_SNAPSHOT_BYTES)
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
    assert.equal(opening.brief.rest!.tool, 'read_lot')
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, attemptId))
      const rest = await call(session, 'read_lot', opening.brief.rest!.arguments)
      assert.equal(rest.ok, true, JSON.stringify(rest))
      assert.equal(rest.brief!.view, 'sealed')

      // The lot edit is held only in a stored page; editing the lot again leaves that page as sealed.
      const sealedPages = await allPages(session, led.id, { revision: manifest.brief.revision })
      assert.equal(sealedPages.length, manifest.brief.pages.length)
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
      assert.equal(hasNote(current), true)
      assert.equal(hasNote(sealed), false)
      assert.ok(BigInt(current[0].revision) > BigInt(manifest.brief.revision))
      assert.equal(current[0].newer, null)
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
      assert.equal(second.ok, true, JSON.stringify(second))
      assert.equal(second.brief!.revision, first.brief!.revision)
      assert.equal(second.brief!.sha256, first.brief!.sha256)
      assert.deepEqual(second.brief!.newer, { revision: edited.revision })

      // The views kept are the ones read most recently: continuing a view keeps it among them.
      for (let index = 0; index < BRIEF_VIEWS_PER_ATTEMPT - 1; index += 1) {
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: `Later ${index}.` })
        assert.equal((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
      }
      const third = await call(session, 'read_lot', {
        lot_id: led.id,
        page_token: second.brief!.next_page_token,
      })
      assert.equal(third.ok, true, JSON.stringify(third))
      await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: 'One more view.' })
      assert.equal((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
      const fourth = await call(session, 'read_lot', {
        lot_id: led.id,
        page_token: first.brief!.next_page_token,
      })
      assert.equal(fourth.ok, true, JSON.stringify(fourth))

      // Current views are kept within a bound; a token for one no longer kept is refused.
      for (let index = 0; index < BRIEF_VIEWS_PER_ATTEMPT; index += 1) {
        await edit(fixture, batchId, { kind: 'note', subject_id: led.id, text: `Count ${index}.` })
        assert.equal((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
      }
      const evicted = await call(session, 'read_lot', {
        lot_id: led.id,
        page_token: first.brief!.next_page_token,
      })
      assert.equal(evicted.error, 'brief_revision_unavailable')
    })
  })

  /** A driver that records what the turn was given, then runs the synthetic session. */
  function recording(seen: { instructions: string; tools: string[] }[]): SessionDriver {
    return async (turn, context) => {
      seen.push({ instructions: turn.instructions, tools: [...turn.tools] })
      await syntheticSessionDriver(turn, context)
    }
  }

  test('the claim checks the sealed stage pack and tool profile; a retained /6 input keeps its binding', async (t) => {
    const legacy = await formedBatch(t)
    // The switch turns on after the batch's attempts were sealed as `/6`.
    legacy.fixture.config.syntheticRoute = 'local'
    const seen: { instructions: string; tools: string[] }[] = []
    const deps = { ...legacy.deps, drivers: { 'synthetic-session/1': recording(seen) } }
    const { row } = await successorOf(legacy, 'led 0603 red', 'research')
    assert.equal(
      (await sealedInput(legacy.fixture, row.attempt_id)).manifest.schema_version,
      'bench-intake-input/6',
    )
    assert.equal(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const profile = await legacy.fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_profile WHERE id='synthetic-session/1'",
    )
    assert.equal(seen[0].instructions, profile.rows[0].text)
    assert.equal(seen[0].tools.includes('read_lot'), false)

    const stage = await formedBatch(t, { stageInputs: true })
    const stageDeps = { ...stage.deps, drivers: { 'synthetic-session/1': recording(seen) } }
    const { row: stageRow } = await successorOf(stage, 'led 0603 red', 'research')
    // A paired synthetic worker must leave this local input and its capacity for the right worker.
    const bridge = {
      ...stageDeps,
      config: { ...stageDeps.config, syntheticRoute: 'bridge' as const },
    }
    assert.equal(
      await runSessionTurn(bridge, stageRow.attempt_id, new AbortController().signal),
      'queued',
    )
    assert.equal(seen.length, 1)
    const untouched = await stage.fixture.db.pool.query(
      'SELECT turn_count::text, EXISTS (SELECT 1 FROM agent_slot WHERE attempt_id=$1) AS held FROM agent_session WHERE attempt_id=$1',
      [stageRow.attempt_id],
    )
    assert.deepEqual(untouched.rows, [{ turn_count: '0', held: false }])
    assert.equal(
      await runSessionTurn(stageDeps, stageRow.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const pack = await stage.fixture.db.pool.query<{ text: string }>(
      "SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_stage_instructions WHERE profile_id='synthetic-session/1' AND stage='research'",
    )
    assert.equal(seen[1].instructions, `${profile.rows[0].text}\n\n${pack.rows[0].text}`)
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
    await assert.rejects(
      runSessionTurn(stage.deps, images.attempt_id, new AbortController().signal),
      /agent_input_invalid/,
    )
  })

  test('queueing follows the lead’s sealed version: a retained /6 lead never gets /7 successors', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    fixture.config.syntheticRoute = 'local'
    // New evidence with a new item: the `/6` lead forms a lot and publishes its identity.
    // Read from the label, since a note delivered after sealing is not citable (#389).
    await seedPhoto(fixture, batchId, { width: 768, height: 512 }, '10k resistor')
    await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.equal(await runSessionTurn(deps, leadAttempt, new AbortController().signal), 'finished')
    const resistor = await batch.lot('10k resistor')
    const queued = await batch.successors(resistor.id)
    assert.equal(queued.length, 2)
    for (const row of queued) {
      assert.equal(
        decodeSessionInput(row.input_bytes, row.input_digest).schema_version,
        'bench-intake-input/6',
      )
    }
  })

  test('a legacy regroup supersedes a successor queued for a resume, and its replacement stays /6', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    fixture.config.syntheticRoute = 'local'
    const { lot: led, row: research } = await successorOf(batch, 'led 0603 red', 'research')
    assert.equal(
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
    await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.equal(await runSessionTurn(deps, leadAttempt, new AbortController().signal), 'finished')
    const prior = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [research.attempt_id],
    )
    assert.equal(prior.rows[0].state, 'superseded')
    const replaced = (await batch.successors(led.id)).find((row) => row.stage === 'research')!
    assert.notEqual(replaced.attempt_id, research.attempt_id)
    assert.equal(
      decodeSessionInput(replaced.input_bytes, replaced.input_digest).schema_version,
      'bench-intake-input/6',
    )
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
    assert.equal(replaced.manifest.schema_version, 'bench-intake-input/6')
  })

  async function stageInputsOf(fixture: Fixture, attemptIds: readonly string[]) {
    const versions: [string, string][] = []
    for (const attemptId of attemptIds) {
      const { manifest } = await sealedInput(fixture, attemptId)
      versions.push([manifest.stage, manifest.schema_version])
    }
    return versions.sort()
  }

  test('Start before a lead follows the configuration on both synthetic routes', async (t) => {
    const { processingFixture } = await import('#test/support/processing.ts')
    for (const route of ['local', 'bridge'] as const) {
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      t.after(() => fixture.dispose())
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
        assert.equal(started.status, 409, JSON.stringify(started.value))
        assert.equal((started.value as { code?: string }).code, 'match_waiting')
        await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [capture.packetA.id] })
        await settleMatch(fixture)
        const match = (await fixture.http(`/batches/${batchId}/match`)).value as {
          questions: { id: string; revision: string; lot_id: string; kind: string }[]
        }
        const asked = match.questions.find((question) => question.lot_id === capture.packetA.id)!
        assert.equal(asked.kind, 'unresolved')
        const decided = await fixture.http(
          `/batches/${batchId}/match/questions/${asked.id}/answers`,
          {
            expected_question_revision: asked.revision,
            steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
          },
        )
        assert.equal(decided.status, 200, JSON.stringify(decided.value))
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
        assert.equal(inventoryOnly.status, 422)
      } else {
        // Today's Start: Inventory waits for current Research and Images.
        assert.equal(started.status, 409)
        assert.equal((started.value as { code?: string }).code, 'inventory_waiting')
        const research = await fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: capture.batch.revision,
          subject_ids: [capture.packetA.id],
          stages: ['research', 'images'],
        })
        assert.equal(research.status, 202, JSON.stringify(research.value))
        const ids = await receiptAttempts(fixture, research.value)
        assert.deepEqual(await stageInputsOf(fixture, ids), [
          ['images', 'bench-intake-input/6'],
          ['research', 'bench-intake-input/6'],
        ])
      }
    }
  })

  test('the brief is the same for an unchanged batch, and its entries stay within their sections', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const manifest = stageInput((await sealedInput(batch.fixture, row.attempt_id)).manifest)
    const first: SessionBriefDto = await currentBrief(batch.fixture, batch.batchId, manifest)
    const second = await currentBrief(batch.fixture, batch.batchId, manifest)
    assert.equal(canonicalRecord(first), canonicalRecord(second))
    let offset = 0
    for (const section of first.sections) {
      offset += section.count
    }
    assert.equal(offset, first.entries.length)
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
      assert.equal(await keepCurrentView(client, row.attempt_id, large), true)
      return keptCurrentView(client, row.attempt_id, briefDigest(large))
    })
    assert.equal(canonicalRecord(read), canonicalRecord(large))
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
    assert.equal(alone.entry_count, 1)
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, attemptId))
      const pages = await allPages(session, led.id, {})
      assert.ok(pages.some((page) => page.entries.length === 1 && page.entries[0].kind === 'note'))
    })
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
        assert.equal((await call(session, 'read_lot', { lot_id: led.id })).ok, true)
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

  test('Start pins the lot’s own identity, not another lot’s that cites its observations', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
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
          schema_version: 'examine-identity/1',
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
      assert.equal(published.ok, true, JSON.stringify(published))
    })
    const attemptId = await requeueResearch(fixture, batchId, led.id)
    const manifest = stageInput((await sealedInput(fixture, attemptId)).manifest)
    assert.deepEqual(manifest.pinned_proposal_ids, [ledIdentity.id])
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
    assert.equal(started.status, 422)
    assert.equal((started.value as { code: string }).code, 'unsupported_processing_profile')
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
      assert.equal(third.ok, true, JSON.stringify(third))
      assert.equal(third.brief!.sha256, first.brief!.sha256)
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
      assert.equal(kept.ok, true)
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
      assert.equal(fresh.error, 'brief_revision_unavailable')
      const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
      const sealedPage = await call(session, 'read_lot', {
        lot_id: led.id,
        revision: sealed.brief.revision,
      })
      assert.equal(sealedPage.ok, true, JSON.stringify(sealedPage))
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
      assert.equal(again.ok, true, JSON.stringify(again))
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
      assert.equal(republished.ok, true, JSON.stringify(republished))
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
      assert.equal(jobs.rows[0].state, 'failed')
    })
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
    assert.equal(started.status, 422)
    assert.equal((started.value as { code: string }).code, 'unsupported_processing_profile')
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
      assert.equal(shelf.group_id, group)
      assert.equal(shelf.evidence_id, null)
      const counted = current.find((note) => note.text === 'Counted 24 on the tray')!
      assert.equal(counted.evidence_id, tray.evidence_id)
      assert.equal(counted.group_id, null)
      assert.equal(counted.subject_id, null)
      // The sealed view still has the note the session started from, with its photo.
      const sealedPages = await allPages(session, led.id, { revision: sealed.brief.revision })
      const original = ofKind(
        sealedPages.flatMap((page) => page.entries),
        'note',
      )
      assert.equal(
        original.some((note) => note.text === 'Keep the shelf together'),
        false,
      )
      const first = original.find((note) => note.text.includes('16 MHz'))!
      assert.equal(first.evidence_id, tray.evidence_id)
      assert.ok(sealedPages[0].newer)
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
        assert.equal(entry.text, `${index}${'\u{1F4C4}'.repeat(8191)}`)
      }
    })
  })

  test('a /7 lead under a configuration that can’t seal /7 keeps its identity and queues nothing', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const before = await batch.successors(led.id)
    const [identity] = await batch.identities(led.id)
    fixture.config.syntheticRoute = 'bridge'
    fixture.config.profileId = 'native-agent/2'
    // Provider settings can't be read at all now: both paths must decide before reading them.
    await fixture.db.pool.query(
      `REVOKE SELECT ON agent_settings,agent_provider_settings FROM ${fixture.api.name},${fixture.writer.name}`,
    )
    // The lead publishes its identity again: it stands, and no successor is replaced.
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(fixture, leadAttempt))
      const published = await call(lead, 'propose', { proposal: value.rows[0].value })
      assert.equal(published.ok, true, JSON.stringify(published))
    })
    assert.deepEqual(
      (await batch.successors(led.id)).map((row) => row.attempt_id),
      before.map((row) => row.attempt_id),
    )
    // Start fresh on a stopped successor reads as refused, without a provider settings read.
    const research = before.find((row) => row.stage === 'research')!
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      research.attempt_id,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [research.attempt_id],
    )
    const eligibility = await transaction(fixture.api.pool, (client) =>
      startFreshEligibility(client, fixture.config, [research.job_id]),
    )
    assert.deepEqual(eligibility.get(research.job_id), {
      allowed: false,
      reason: 'unsupported_processing_profile',
    })
  })

  test('a same-item mark flags its lot with that reason and is not a reading correction', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    // A later photo of the same reel joins the LED lot, so it has two observations.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.equal(await runSessionTurn(deps, leadAttempt, new AbortController().signal), 'finished')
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
      assert.equal(lot.reexamine, true)
      assert.deepEqual(
        lot.reexamine_reasons.map((reason) => [reason.reason, reason.revision]),
        [
          ['same_item_changed', marked.revision],
          ['same_item_changed', cleared.revision],
        ],
      )
      // Neither observation's reading changed, so neither reads as a correction.
      const corrected = ofKind(entries, 'correction').map((entry) => entry.observation_id)
      assert.equal(corrected.includes(first), false)
      assert.equal(corrected.includes(second), false)
    })
  })

  test('an operator’s exclusion is a human lot edit with its own id', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { lot: crystal, row } = await successorOf(batch, '16 mhz crystal', 'research')
    const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
    assert.equal(ofKind(inlineEntries(sealed), 'lot_edit').length, 0)
    await edit(fixture, batchId, { kind: 'lot_exclusion', lot_id: crystal.id, reason: 'Not ours' })
    await withClients(async (open) => {
      const session = await open(batch.deps.toolUrl, await running(fixture, row.attempt_id))
      const excluded = ofKind(
        (await allPages(session, crystal.id, {})).flatMap((page) => page.entries),
        'lot_edit',
      )
      assert.equal(excluded.length, 1)
      assert.equal(excluded[0].excluded!.reason, 'Not ours')
      // Clearing the exclusion of an otherwise untouched agent lot leaves no human edit; setting
      // it again gives a new state, so a new id.
      await edit(fixture, batchId, { kind: 'lot_exclusion', lot_id: crystal.id, reason: null })
      const cleared = ofKind(
        (await allPages(session, crystal.id, {})).flatMap((page) => page.entries),
        'lot_edit',
      )
      assert.equal(cleared.length, 0)
      await edit(fixture, batchId, {
        kind: 'lot_exclusion',
        lot_id: crystal.id,
        reason: 'Not ours',
      })
      const again = ofKind(
        (await allPages(session, crystal.id, {})).flatMap((page) => page.entries),
        'lot_edit',
      )
      assert.notEqual(again[0].edit_id, excluded[0].edit_id)
      // The sealed view is unchanged.
      const sealedEntries = (
        await allPages(session, crystal.id, { revision: sealed.brief.revision })
      ).flatMap((page) => page.entries)
      assert.equal(ofKind(sealedEntries, 'lot_edit').length, 0)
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

  test('a question its job has moved past reads as superseded in the brief', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadAttempt } = batch
    const { lot: led, row } = await successorOf(batch, 'led 0603 red', 'research')
    assert.equal(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'waiting_input',
    )
    const lead = (await sealedInput(fixture, leadAttempt)).manifest
    const stateOf = async () => {
      const [question] = ofKind((await currentBrief(fixture, batchId, lead)).entries, 'question')
      return question.state
    }
    assert.equal(await stateOf(), 'open')
    // Research is started again: the question's attempt is no longer the job's, as the
    // Processing read also shows.
    await requeueResearch(fixture, batchId, led.id)
    assert.equal(await stateOf(), 'superseded')
    const processing = (await fixture.http(`/batches/${batchId}/processing`)).value as {
      jobs: { questions: { state: string }[] }[]
    }
    assert.deepEqual(
      processing.jobs.flatMap((job) => job.questions.map((question) => question.state)),
      ['superseded'],
    )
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
      assert.equal(lot.reexamine_reasons.length, 100)
      assert.equal(lot.reexamine_reasons_omitted, 1000)
      const sealedPage = await call(lead, 'read_batch', { revision: sealed.brief.revision })
      assert.equal(sealedPage.ok, true, JSON.stringify(sealedPage))
    })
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
      assert.equal(asked.ok, true, JSON.stringify(asked))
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
    assert.equal(question.title, 'Who made it?')
    assert.equal(question.state, 'superseded')
    const processing = (await fixture.http(`/batches/${batchId}/processing`)).value as {
      jobs: { id: string; questions: { state: string }[] }[]
    }
    const research = processing.jobs.find((item) => item.id === row.job_id)!
    assert.deepEqual(
      research.questions.map((item) => item.state),
      ['superseded'],
    )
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
      assert.equal(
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
      assert.equal(recovered.ok, true, JSON.stringify(recovered))
      assert.equal(ofKind(recovered.brief!.entries, 'instruction').length, 0)
    })
    // A new input seals again too.
    const attemptId = await requeueResearch(fixture, batchId, led.id)
    assert.equal(stageInput((await sealedInput(fixture, attemptId)).manifest).stage, 'research')
  })

  /** A group holding the batch's photo, with a saved instruction, and a batch-wide instruction. */
  async function groupedInstructions(fixture: Fixture, batchId: string) {
    // The API's own role edits media, as the media routes do, so the withdrawal runs under it.
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const mediaRevision = async () =>
      (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM media_batch WHERE batch_id=$1',
          [batchId],
        )
      ).rows[0].revision
    const media = async (change: MediaEditDto['change']) =>
      (await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
        expected_revision: await mediaRevision(),
        change,
      })) as MediaSnapshotDto
    const grouped = await media({ kind: 'group', label: 'Shelf' })
    const group = grouped.groups[0].id
    const tray = grouped.evidence[0].id
    await media({ kind: 'move', evidence_id: tray, group_id: group })
    await fixture.db.pool.query(
      `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3),
           (gen_random_uuid(),$1,NULL,1,'Count every reel',$3)`,
      [batchId, group, fixture.identity.actor],
    )
    await deliverInstructions(fixture.api.pool, fixture.config, batchId)
    return { group, ungroup: () => media({ kind: 'ungroup', group_id: group }) }
  }

  /** The instruction texts a session's history shows. */
  async function historyInstructions(fixture: Fixture, batchId: string, jobId: string) {
    const history = (await fixture.http(`/batches/${batchId}/processing/${jobId}/history`))
      .value as {
      entries: { details: { kind: string; text?: string } }[]
    }
    assert.ok(Array.isArray(history.entries), JSON.stringify(history))
    return history.entries
      .filter((entry) => entry.details.kind === 'instruction')
      .map((entry) => entry.details.text ?? '')
      .sort()
  }

  /** The instruction texts a session would be given now: pending, and not withdrawn. */
  async function pendingInstructions(fixture: Fixture, lineageId: string) {
    // Read directly: `read_inbox` would give them, and given items are no longer withdrawn.
    const rows = await fixture.db.pool.query<{ text: string }>(
      `SELECT i.payload->>'text' AS text FROM agent_session_inbox i
      WHERE i.session_lineage_id=$1 AND i.kind='instruction'
        AND i.seq > coalesce((SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1),0)
        AND NOT EXISTS (SELECT 1 FROM agent_session_inbox_withdrawal w WHERE w.item_id=i.id)`,
      [lineageId],
    )
    return rows.rows.map((row) => row.text).sort()
  }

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
      pendingSessionInbox(client, row.job_id),
    )
    assert.equal(pending, 1)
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

  test('an instruction given to a /7 session before the ungroup isn’t withdrawn, though not yet acknowledged', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    // `read_inbox` returns both; the session acknowledges them only on its next read.
    const given = await transaction(fixture.runner.pool, async (client) => {
      await lockInboxBatch(client, row.job_id)
      return (await readSessionInbox(client, row.job_id, 0n)).items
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

  test('a replacement isn’t given a retired group’s instruction its predecessor was given but never acknowledged', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    await transaction(fixture.runner.pool, async (client) => {
      await lockInboxBatch(client, row.job_id)
      await readSessionInbox(client, row.job_id, 0n)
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
    assert.equal(withdrawn.rowCount, 0)
  })

  test('a wake planned from an earlier idle state restores the state it found once its group instruction is withdrawn', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    let driven = 0
    let script: SessionDriver = async () => undefined
    const deps = {
      ...batch.deps,
      drivers: {
        'synthetic-session/1': ((turn, context) => {
          driven += 1
          return script(turn, context)
        }) as SessionDriver,
      },
    }
    const turn = (next: SessionDriver) => {
      script = next
      return runSessionTurn(deps, row.attempt_id, new AbortController().signal)
    }
    const readsAll: SessionDriver = async (session) => {
      for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
        session.onDelivered(item.seq)
      }
    }
    // The first turn crashes, and a message is waiting: a wake plans from `interrupted`.
    assert.equal(
      await turn(async () => {
        throw new NativeSessionError('agent_process_failed')
      }),
      'interrupted',
    )
    assert.equal(await send(fixture, batchId, row.job_id, row.attempt_id), 'accepted')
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
    let group = ''
    // Before the wake locks, another worker wakes the session and its turn finishes; then a group's
    // instruction is saved and delivered.
    const stale = landingAfterQuery(fixture.runner.pool, PLAN_READ, async () => {
      const queued = await transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, row.job_id),
      )
      assert.equal(queued, row.attempt_id)
      assert.equal(await turn(readsAll), 'finished')
      group = (await media({ kind: 'group', label: 'Shelf' })).groups[0].id
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
         VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3)`,
        [batchId, group, fixture.identity.actor],
      )
      await deliverInstructions(fixture.api.pool, fixture.config, batchId)
      assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Keep the shelf together'])
    })
    const woken = await transaction(stale.pool, (client) => queueSessionResume(client, row.job_id))
    assert.equal(stale.state.landed, true)
    assert.equal(woken, row.attempt_id, 'the instruction wakes it')
    // The wake kept the state it found under its locks, not the one it planned from.
    const kept = await fixture.db.pool.query<{ from_state: string }>(
      'SELECT from_state FROM agent_session_resume WHERE attempt_id=$1',
      [row.attempt_id],
    )
    assert.deepEqual(kept.rows, [{ from_state: 'finished' }])
    const before = await fixture.db.pool.query<{ turn_count: string }>(
      'SELECT turn_count::text FROM agent_session WHERE attempt_id=$1',
      [row.attempt_id],
    )
    // The operator ungroups before the claim: the instruction is withdrawn, so the claim runs no
    // turn and puts the session back as the wake found it.
    await media({ kind: 'ungroup', group_id: group })
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), [])
    driven = 0
    assert.equal(await turn(readsAll), 'finished')
    assert.equal(driven, 0, 'no turn ran')
    const after = await fixture.db.pool.query<{ state: string; turn_count: string }>(
      'SELECT session_state AS state, turn_count::text FROM agent_session WHERE attempt_id=$1',
      [row.attempt_id],
    )
    assert.deepEqual(after.rows[0], { state: 'finished', turn_count: before.rows[0].turn_count })
  })

  test('a /7 session keeps an instruction it read before the ungroup, and isn’t woken by a withdrawn one', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    // The session runs, reading the batch's instruction, and waits on its question.
    await fixture.db.pool.query(
      `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,NULL,1,'Count every reel',$2)`,
      [batchId, fixture.identity.actor],
    )
    await deliverInstructions(fixture.api.pool, fixture.config, batchId)
    assert.equal(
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
    assert.equal(resumed, undefined)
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
      assert.equal(await waking, undefined)
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }

    // Queued for an item withdrawn before its claim, the session goes back to waiting, no turn run.
    const drawer = await groupInstruction('Drawer', 'Check the drawer')
    const queued = await transaction(fixture.runner.pool, (client) =>
      queueSessionResume(client, row.job_id),
    )
    assert.equal(queued, row.attempt_id)
    const turns = async () =>
      (
        await fixture.db.pool.query<{ turn_count: string; session_state: string }>(
          'SELECT turn_count::text, session_state FROM agent_session WHERE attempt_id=$1',
          [row.attempt_id],
        )
      ).rows[0]
    const before = await turns()
    await media({ kind: 'ungroup', group_id: drawer })
    assert.equal(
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
    assert.equal(
      await transaction(fixture.runner.pool, (client) => queueSessionResume(client, row.job_id)),
      row.attempt_id,
    )
    await media({ kind: 'ungroup', group_id: crate })
    assert.equal(
      await runSessionTurn(deps, row.attempt_id, new AbortController().signal),
      'interrupted',
    )
    assert.deepEqual(await turns(), { turn_count: before.turn_count, session_state: 'interrupted' })
    const attempt = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [row.attempt_id],
    )
    assert.equal(attempt.rows[0].state, 'interrupted')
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
      assert.notEqual(await turn, 'queued')
      const state = await fixture.db.pool.query<{ session_state: string }>(
        'SELECT session_state FROM agent_session WHERE attempt_id=$1',
        [row.attempt_id],
      )
      assert.notEqual(state.rows[0].session_state, 'queued')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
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

  test('a lineage’s first /7 attempt doesn’t inherit a /6 attempt’s pending retired-group instruction', async (t) => {
    const { processingFixture } = await import('#test/support/processing.ts')
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    t.after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    await photoWithNote(fixture, batchId, 'Tray', 'Packet A note')
    const start = async () => {
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        subject_ids: [capture.packetA.id],
        stages: ['research'],
      })
      assert.equal(started.status, 202, JSON.stringify(started.value))
      return started.value as { job_ids: string[]; attempt_ids: string[] }
    }
    // A `/6` Research job, given a group instruction it hasn't read; then the group is ungrouped.
    const first = await start()
    const jobId = first.job_ids[0]
    const { ungroup } = await groupedInstructions(fixture, batchId)
    await ungroup()
    assert.deepEqual(await pendingInstructions(fixture, jobId), [
      'Count every reel',
      'Keep the shelf together',
    ])
    // The switch goes on, and Match, once the operator decides, queues the lineage's first `/7`
    // attempt.
    fixture.config.syntheticRoute = 'local'
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [capture.packetA.id] })
    await settleMatch(fixture)
    const match = (await fixture.http(`/batches/${batchId}/match`)).value as {
      questions: { id: string; revision: string; lot_id: string }[]
    }
    const asked = match.questions.find((question) => question.lot_id === capture.packetA.id)!
    const decided = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
    })
    assert.equal(decided.status, 200, JSON.stringify(decided.value))
    const second = await fixture.db.pool.query<{ attempt_id: string }>(
      'SELECT current_attempt_id AS attempt_id FROM processing_job WHERE id=$1',
      [jobId],
    )
    assert.equal(
      (await sealedInput(fixture, second.rows[0].attempt_id)).manifest.schema_version,
      'bench-intake-input/7',
    )
    assert.deepEqual(await pendingInstructions(fixture, jobId), ['Count every reel'])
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
      assert.equal(read.ok, true, JSON.stringify(read))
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
      assert.equal(again.ok, true, JSON.stringify(again))
      assert.equal(again.brief!.sha256, kept)
      assert.deepEqual(mentions(again.brief!.entries), [])
    })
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
    assert.equal(servedLot.observation_ids.includes(gone.observation.id), false)
    assert.ok(servedLot.observation_ids.includes(other.observation.id))
    const observations = ofKind(served, 'observation')
    assert.deepEqual(
      observations.map((entry) => entry.observation.id),
      [other.observation.id],
    )
    assert.equal(observations[0].observation.same_item_as, undefined)
    assert.equal(ofKind(served, 'evidence').length, 0)
    assert.equal(JSON.stringify(served).includes(gone.observation.id), false)
  })
})
