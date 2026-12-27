import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  validate,
  type AgentSessionListDto,
  type AgentSessionQueryDto,
  type ProcessingStateDto,
  type SessionFailureDto,
} from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { transaction } from '#/db/database.ts'
import {
  NativeSessionError,
  providerError,
  sessionFailure,
} from '#/agents/failures/failure-model.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { readSessionHistory } from '#/agents/tools/history.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { processingService } from '#/processing/processing.service.ts'
import {
  type Fixture,
  type Capture,
  type Step,
  failedStep,
  sessionChain,
  finishedSessions,
  holdSlot,
  list,
} from '#test/support/agent-session-rows.ts'

useSystemClock()

describe('the Agents page’s session rows', () => {
  const supersededFailure: Step = { path: ['running', 'failed', 'superseded'], session: 'failed' }

  // The browser's local day in UTC+11, which spans UTC midnight.
  const LOCAL_DAY = {
    day_start: '2026-11-24T00:00:00.000+11:00',
    day_end: '2026-11-25T00:00:00.000+11:00',
  }

  /** Dates an attempt's latest transition, as if it had ended then. */
  async function endedAt(f: Fixture, attemptId: string, at: string) {
    await transaction(f.db.pool, async (client) => {
      await client.query(
        'ALTER TABLE processing_transition DISABLE TRIGGER processing_transition_immutable',
      )
      await client.query(
        `UPDATE processing_transition SET created_at=$2
        WHERE sequence=(SELECT max(sequence) FROM processing_transition WHERE attempt_id=$1)`,
        [attemptId, at],
      )
      await client.query(
        'ALTER TABLE processing_transition ENABLE TRIGGER processing_transition_immutable',
      )
    })
  }

  /** Dates every transition of an attempt into `state`. */
  async function enteredAt(f: Fixture, attemptId: string, state: ProcessingStateDto, at: string) {
    await transaction(f.db.pool, async (client) => {
      await client.query(
        'ALTER TABLE processing_transition DISABLE TRIGGER processing_transition_immutable',
      )
      await client.query(
        'UPDATE processing_transition SET created_at=$3 WHERE attempt_id=$1 AND state=$2',
        [attemptId, state, at],
      )
      await client.query(
        'ALTER TABLE processing_transition ENABLE TRIGGER processing_transition_immutable',
      )
    })
  }

  /** Dates when an attempt was queued, which orders the list. */
  async function queuedAt(f: Fixture, attemptId: string, at: string) {
    await transaction(f.db.pool, async (client) => {
      await client.query('ALTER TABLE agent_session DISABLE TRIGGER agent_session_identity')
      await client.query('UPDATE agent_session SET queued_at=$2 WHERE attempt_id=$1', [
        attemptId,
        at,
      ])
      await client.query('ALTER TABLE agent_session ENABLE TRIGGER agent_session_identity')
    })
  }

  async function recordFailure(f: Fixture, attemptId: string, diagnostic: SessionFailureDto) {
    await f.db.pool.query(
      `INSERT INTO agent_session_failure(id,attempt_id,turn_count,diagnostic)
     VALUES($1,$2,(SELECT turn_count FROM agent_session WHERE attempt_id=$2),$3::jsonb)`,
      [diagnostic.id, attemptId, JSON.stringify(diagnostic)],
    )
  }

  function diagnostic(
    attemptId: string,
    jobId: string,
    error: unknown,
    provider: 'claude' | 'codex',
  ) {
    return sessionFailure(error, {
      attemptId,
      lineageId: jobId,
      turn: '0',
      stage: 'turn',
      provider,
    })
  }

  async function status(f: Fixture, attemptId: string, seq: number, text: string) {
    await f.db.pool.query(
      "INSERT INTO agent_session_outbox(session_id,seq,kind,payload) VALUES($1,$2,'status',$3)",
      [attemptId, seq, JSON.stringify({ text })],
    )
  }

  async function allPages(f: Fixture, query: AgentSessionQueryDto) {
    const rows: AgentSessionListDto['sessions'] = []
    let before: string | undefined
    do {
      const page = await list(f, { ...query, ...(before ? { before } : {}) })
      rows.push(...page.sessions)
      before = page.next_before ?? undefined
    } while (before)
    return rows
  }

  test('one row per session, filtered before paging, with scoped counts and filter-independent totals', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const heyyy = await f.seedCapture()
      const spill = await f.seedCapture()
      const archived = await f.seedCapture()
      const filler = await f.seedCapture()
      // Heyyy: a retried Research session now working, a recovered Images session and one waiting.
      const research = await sessionChain(f, heyyy, heyyy.packetA, [
        supersededFailure,
        supersededFailure,
        { path: ['running'], session: 'running' },
      ])
      const recovered = await sessionChain(
        f,
        heyyy,
        heyyy.packetA,
        [supersededFailure, { path: ['running', 'ready'], session: 'finished' }],
        'images',
      )
      const waiting = await sessionChain(f, heyyy, heyyy.packetB, [
        { path: ['running', 'waiting_for_user'], session: 'waiting_input' },
      ])
      // Spill: one that can't resume and one waiting for the provider's sign-in.
      const stuck = await sessionChain(f, spill, spill.packetA, [
        { path: ['running', 'interrupted'], session: 'resume_unavailable' },
      ])
      const signIn = await sessionChain(f, spill, spill.packetB, [
        { path: ['running', 'waiting_for_login'], session: 'waiting_for_login' },
      ])
      // A live failure and a queued session, both beyond the first page of All.
      const failed = await sessionChain(f, spill, spill.packetA, [failedStep], 'images')
      const queued = await sessionChain(
        f,
        heyyy,
        heyyy.packetB,
        [{ path: [], session: 'queued' }],
        'images',
      )
      const old = await sessionChain(f, archived, archived.packetA, [failedStep])
      await f.db.pool.query('UPDATE capture_batch SET archived=true WHERE id=$1', [
        archived.batch.id,
      ])
      // Newer finished sessions push the ones needing attention beyond the first page of All.
      const fillers = await finishedSessions(f, filler, 52)
      // The retry chain straddles the old attempt page: its current attempt is the newest of all,
      // its first older than every filler.
      await queuedAt(f, research.current, '2030-01-01T00:00:00.000Z')
      await queuedAt(f, research.attempts[0], '2020-01-01T00:00:00.000Z')
      const byQueueTime = await f.db.pool.query<{ attempt_id: string }>(
        'SELECT attempt_id FROM agent_session ORDER BY queued_at DESC, attempt_id DESC',
      )
      const rank = (attemptId: string) =>
        byQueueTime.rows.findIndex((attempt) => attempt.attempt_id === attemptId)
      assert.ok(rank(research.current) < 50)
      assert.ok(rank(research.attempts[0]) >= 50)
      const firstStart = '2026-11-20T01:02:03.000Z'
      await enteredAt(f, research.attempts[0], 'running', firstStart)
      const fillerStart = '2026-11-21T04:05:06.000Z'
      await enteredAt(f, fillers[0].attempts[0], 'running', fillerStart)

      const everything = await list(f)
      assert.strictEqual(everything.filter, 'all')
      assert.strictEqual(everything.sessions.length, 50)
      assert.ok(everything.next_before)
      assert.strictEqual(everything.sessions[0].job_id, research.job)
      for (const hidden of [stuck, failed, queued]) {
        assert.ok(!everything.sessions.some((row) => row.job_id === hidden.job))
      }
      const all = await allPages(f, {})
      assert.strictEqual(all.length, 60)
      assert.strictEqual(new Set(all.map((row) => row.job_id)).size, 60)

      const attention = await list(f, { filter: 'needs_attention' })
      assert.deepEqual(
        new Set(attention.sessions.map((row) => row.job_id)),
        new Set([waiting.job, stuck.job, signIn.job, failed.job]),
      )
      assert.strictEqual(attention.next_before, null)
      assert.deepEqual(attention.counts, {
        needs_attention: 4,
        working: 1,
        waiting: 1,
        queued: 1,
        all: 60,
      })
      // Slots, waiting and queued ignore the filter and the page; the batch summary lists every
      // live batch, with Heyyy's earliest start from its first attempt's run.
      await holdSlot(f, research.current)
      const held = await list(f, { filter: 'needs_attention' })
      assert.deepEqual(held.totals, { slots_in_use: 1, queued: 1, waiting: 1 })
      const summary = new Map(held.batches.map((batch) => [batch.batch_id, batch]))
      assert.strictEqual(summary.has(archived.batch.id), false)
      assert.strictEqual(summary.get(heyyy.batch.id)!.matching, 1)
      assert.strictEqual(summary.get(heyyy.batch.id)!.sessions, 4)
      assert.strictEqual(summary.get(heyyy.batch.id)!.first_started_at, firstStart)
      assert.strictEqual(summary.get(spill.batch.id)!.matching, 3)
      assert.strictEqual(summary.get(filler.batch.id)!.matching, 0)
      assert.strictEqual(summary.get(filler.batch.id)!.first_started_at, fillerStart)

      // A resumed turn runs again later; the batch's first start doesn't move.
      await f.db.pool.query("UPDATE processing_attempt SET state='waiting_for_user' WHERE id=$1", [
        research.current,
      ])
      await f.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
        research.current,
      ])
      const resumed = await list(f, { filter: 'working', batch_id: heyyy.batch.id })
      assert.strictEqual(resumed.batches[0].first_started_at, firstStart)

      const row = everything.sessions.find((session) => session.job_id === research.job)
      const retried = row ?? all.find((session) => session.job_id === research.job)!
      assert.strictEqual(retried.attempt_id, research.current)
      assert.strictEqual(retried.attempt_number, 3)
      assert.strictEqual(retried.latest_on_job, true)
      assert.strictEqual(retried.earlier_attempt_count, 2)
      assert.deepEqual(
        retried.earlier_attempts.map((attempt) => [attempt.number, attempt.state]),
        [
          [2, 'superseded'],
          [1, 'superseded'],
        ],
      )
      assert.ok(retried.earlier_attempts.every((attempt) => attempt.ended_at))
      assert.strictEqual(retried.runs_on, 'fixture')
      assert.strictEqual(retried.web, null)
      assert.strictEqual(retried.archived, false)

      // A failure followed by a successful retry no longer needs attention.
      assert.ok(!attention.sessions.some((session) => session.job_id === recovered.job))
      // Archived batches only under All.
      const archivedRow = all.find((session) => session.job_id === old.job)!
      assert.strictEqual(archivedRow.archived, true)
      const allBatches = await list(f)
      assert.strictEqual(
        allBatches.batches.find((batch) => batch.batch_id === archived.batch.id)?.archived,
        true,
      )
      const failedAnywhere = await allPages(f, { filter: 'needs_attention' })
      assert.ok(!failedAnywhere.some((session) => session.job_id === old.job))
    } finally {
      await f.dispose()
    }
  })

  test('the batch-scoped read under All folds a job outside the first Agents page', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const heyyy = await f.seedCapture()
      const other = await f.seedCapture()
      const retried = await sessionChain(f, heyyy, heyyy.packetA, [
        supersededFailure,
        supersededFailure,
        { path: ['running', 'ready'], session: 'finished' },
      ])
      await finishedSessions(f, other, 51)
      const first = await list(f)
      assert.ok(!first.sessions.some((row) => row.job_id === retried.job))
      const scoped = await list(f, { batch_id: heyyy.batch.id })
      assert.strictEqual(scoped.sessions.length, 1)
      assert.strictEqual(scoped.sessions[0].earlier_attempt_count, 2)
      assert.strictEqual(scoped.counts.all, 1)
      assert.deepEqual(
        scoped.batches.map((batch) => batch.batch_id),
        [heyyy.batch.id],
      )
      await expect(list(f, { before: 'bm90LWEtY3Vyc29y' })).rejects.toMatchObject({
        message: 'invalid_session_cursor',
      })
      const yearZero = Buffer.from(
        JSON.stringify(['0000-01-01T00:00:00.000Z', heyyy.batch.id]),
      ).toString('base64url')
      await expect(list(f, { before: yearZero })).rejects.toMatchObject({
        message: 'invalid_session_cursor',
      })
    } finally {
      await f.dispose()
    }
  })

  test("Done today follows the browser's day and each attempt's recorded end", async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      // Settled a turn yesterday, cancelled at 01:00 local today (still the 23rd in UTC).
      const cancelled = await sessionChain(f, capture, capture.packetA, [
        { path: ['running', 'ready', 'cancelled'], session: 'cancelled' },
      ])
      await f.db.pool.query(
        "UPDATE agent_session SET finished_at='2026-11-23T10:00:00Z' WHERE attempt_id=$1",
        [cancelled.current],
      )
      await endedAt(f, cancelled.current, '2026-11-23T14:00:00Z')
      // Ended at 23:30 local yesterday.
      const yesterday = await sessionChain(f, capture, capture.packetB, [
        { path: ['running', 'ready'], session: 'finished' },
      ])
      await endedAt(f, yesterday.current, '2026-11-23T12:30:00Z')
      // Cancelled this morning, its worker not yet reaped: it still holds its slot.
      const stopping = await sessionChain(
        f,
        capture,
        capture.packetA,
        [{ path: ['running', 'cancelled'], session: 'cancelling' }],
        'images',
      )
      await endedAt(f, stopping.current, '2026-11-24T01:00:00Z')
      await holdSlot(f, stopping.current)

      const done = await list(f, { filter: 'done_today', ...LOCAL_DAY })
      assert.deepEqual(
        new Set(done.sessions.map((row) => row.job_id)),
        new Set([cancelled.job, stopping.job]),
      )
      assert.strictEqual(done.counts.done_today, 2)
      const working = await list(f, { filter: 'working', ...LOCAL_DAY })
      assert.strictEqual(working.sessions.length, 0)
      assert.strictEqual(working.counts.working, 0)
      // The Done today count is the same while another chip is selected.
      assert.strictEqual(working.counts.done_today, 2)
      assert.strictEqual(working.totals.slots_in_use, 1)
      const stoppingRow = (await list(f, LOCAL_DAY)).sessions.find(
        (row) => row.job_id === stopping.job,
      )!
      assert.strictEqual(stoppingRow.occupies_lane, true)
      assert.strictEqual(stoppingRow.state_since, '2026-11-24T01:00:00.000Z')
      // A UTC day would count differently, so the bounds the browser sent decide.
      const utc = await list(f, {
        filter: 'done_today',
        day_start: '2026-11-24T00:00:00.000Z',
        day_end: '2026-11-25T00:00:00.000Z',
      })
      assert.deepEqual(
        utc.sessions.map((row) => row.job_id),
        [stopping.job],
      )
      assert.strictEqual((await list(f)).counts.done_today, undefined)
      await expect(list(f, { filter: 'done_today' })).rejects.toMatchObject({
        message: 'invalid_session_query',
      })
      await expect(list(f, { day_start: LOCAL_DAY.day_start })).rejects.toMatchObject({
        message: 'invalid_session_query',
      })
      await expect(
        list(f, { day_start: LOCAL_DAY.day_end, day_end: LOCAL_DAY.day_start }),
      ).rejects.toMatchObject({
        message: 'invalid_session_query',
      })
    } finally {
      await f.dispose()
    }
  })

  test('the route takes the query and refuses anything else', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      await sessionChain(f, capture, capture.packetA, [failedStep])
      const query = new URLSearchParams({ filter: 'needs_attention', batch_id: capture.batch.id })
      const listed = await f.http(`/agent-sessions?${query}`)
      assert.strictEqual(listed.status, 200)
      assert.strictEqual((listed.value as AgentSessionListDto).counts.needs_attention, 1)
      const unknown = await f.http('/agent-sessions?filter=running')
      assert.strictEqual(unknown.status, 400)
      assert.strictEqual(unknown.value.code, 'invalid_session_query')
      const extra = await f.http('/agent-sessions?page=2')
      assert.strictEqual(extra.status, 400)
      const cursor = await f.http('/agent-sessions?before=!!')
      assert.strictEqual(cursor.value.code, 'invalid_session_cursor')
    } finally {
      await f.dispose()
    }
  })

  test('failure summaries carry the sanitized cause and the last status line without debug mode', async () => {
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await f.seedCapture()
      const overloaded = await sessionChain(f, capture, capture.packetA, [failedStep])
      await recordFailure(
        f,
        overloaded.current,
        diagnostic(
          overloaded.current,
          overloaded.job,
          new NativeSessionError('agent_turn_failed', {
            providerError: providerError('claude', { kind: 'overloaded', httpStatus: 529 }),
          }),
          'claude',
        ),
      )
      await status(f, overloaded.current, 1, 'Reading the batch and fetching photos')
      // Two hundred and five later inputs put the status beyond the newest history page.
      for (let index = 0; index < 205; index++) {
        await submitSessionInbox(f.api.pool, {
          binding: f.config,
          batchId: capture.batch.id,
          lineageId: overloaded.job,
          actorId: f.identity.actor,
          idempotencyKey: `later-${index}`,
          kind: 'chat',
          payload: { text: `Later message ${index}` },
        })
      }
      const vm = await sessionChain(f, capture, capture.packetB, [failedStep])
      await recordFailure(
        f,
        vm.current,
        diagnostic(
          vm.current,
          vm.job,
          new NativeSessionError('agent_turn_failed', {
            cause: new NativeSessionError('agent_protocol_invalid'),
          }),
          'claude',
        ),
      )
      const legacy = await sessionChain(f, capture, capture.packetA, [failedStep], 'images')
      const legacyDiagnostic = {
        ...diagnostic(
          legacy.current,
          legacy.job,
          new NativeSessionError('agent_turn_failed'),
          'codex',
        ),
        causes: [],
      }
      await recordFailure(f, legacy.current, legacyDiagnostic)

      const rows = new Map((await list(f)).sessions.map((row) => [row.job_id, row]))
      assert.deepEqual(rows.get(overloaded.job)!.failure!.cause, {
        code: 'agent_turn_failed',
        provider: 'claude',
        provider_error: { kind: 'overloaded', result: null, http_status: 529 },
      })
      const posted = await f.db.pool.query<{ created_at: Date }>(
        'SELECT created_at FROM agent_session_outbox WHERE session_id=$1 AND seq=1',
        [overloaded.current],
      )
      const statusAt = posted.rows[0].created_at.toISOString()
      assert.deepEqual(rows.get(overloaded.job)!.failure!.last_status, {
        text: 'Reading the batch and fetching photos',
        at: statusAt,
      })
      assert.deepEqual(rows.get(vm.job)!.failure!.cause, {
        code: 'agent_protocol_invalid',
        provider: 'claude',
      })
      assert.strictEqual(rows.get(legacy.job)!.failure!.cause, undefined)
      assert.strictEqual(rows.get(legacy.job)!.failure!.failed_at, legacyDiagnostic.timestamp)

      const history = await readSessionHistory(
        f.api.pool,
        f.config,
        capture.batch.id,
        overloaded.job,
      )
      assert.ok(history.before, 'the newest page leaves older entries')
      assert.ok(!history.entries.some((entry) => entry.details.kind === 'status'))
      const attempt = history.session.attempts[0]
      assert.deepEqual(attempt.failure!.last_status, {
        text: 'Reading the batch and fetching photos',
        at: statusAt,
      })
      assert.strictEqual(attempt.failure!.cause!.provider_error!.http_status, 529)
    } finally {
      await f.dispose()
    }
  })

  test('a session whose sealed input the app would refuse is ineligible while every read still works', async () => {
    const { mediaEditor } = await import('#test/support/media-removal.ts')
    const { seedPhoto } = await import('#test/support/sessions.ts')
    const { grantMedia } = await import('#/media/grants.ts')
    const f = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      await grantMedia(f.db.pool, f.api.name, 'api')
      const capture = await f.seedCapture()
      const healthy = await sessionChain(f, capture, capture.packetA, [failedStep])
      const media = mediaEditor(f.api.pool, f.config, capture.batch.id)
      // A bare batch: no note anywhere, so its lot's only evidence is one photo.
      const created = await f.http('/batches', { title: 'Bare', note: '' })
      assert.strictEqual(created.status, 201)
      const bare = created.value as Capture['batch']
      const added = await f.http(`/batches/${bare.id}/edits`, {
        expected_revision: bare.revision,
        change: { kind: 'add_lot', label: 'Bare lot', note: '', part_subject_id: null },
      })
      assert.strictEqual(added.status, 200)
      const bareBatch = added.value as Capture['batch']
      const bareLot = bareBatch.lots[0]
      const photo = await seedPhoto(f, bare.id, { width: 10, height: 10 }, 'Only photo')
      const bareMedia = mediaEditor(f.api.pool, f.config, bare.id)
      await bareMedia.applied({
        kind: 'link',
        evidence_id: photo.evidence,
        subject_id: bareLot.id,
        linked: true,
      })
      const bareCapture = { batch: bareBatch, packetA: bareLot } as Capture
      const evidenceless = await sessionChain(f, bareCapture, bareLot, [failedStep])
      await bareMedia.applied({ kind: 'remove', evidence_ids: [photo.evidence] })

      // A lot of a Part whose photo is selected as a Part attachment.
      await capture.edit({ kind: 'add_part', label: 'Shared Part' })
      const part = capture.batch.parts.find((item) => item.label === 'Shared Part')!
      await capture.edit({
        kind: 'add_lot',
        label: 'Part lot',
        note: 'Belongs to the shared Part.',
        part_subject_id: part.id,
      })
      const partLot = capture.batch.lots.find((item) => item.label === 'Part lot')!
      const datasheet = await seedPhoto(f, capture.batch.id, { width: 10, height: 10 }, 'Datasheet')
      await media.applied({
        kind: 'link',
        evidence_id: datasheet.evidence,
        subject_id: partLot.id,
        linked: true,
      })
      const attached = await sessionChain(f, capture, partLot, [failedStep])
      await media.applied({
        kind: 'select_attachment',
        subject_id: part.id,
        mode: 'selected',
        version_id: datasheet.version,
        destination: 'part_attachment',
      })

      const rows = new Map((await list(f)).sessions.map((row) => [row.job_id, row]))
      assert.deepEqual(rows.get(evidenceless.job)!.start_fresh, {
        allowed: false,
        reason: 'retained_evidence_required',
      })
      assert.deepEqual(rows.get(attached.job)!.start_fresh, {
        allowed: false,
        reason: 'unsupported_processing_input',
      })
      assert.deepEqual(rows.get(healthy.job)!.start_fresh, { allowed: true })

      const noAnswers = undefined as never
      const repository = processingService(f.api.pool, f.config, noAnswers)
      const snapshot = await repository.read(bare.id)
      assert.deepEqual(snapshot.jobs.find((job) => job.id === evidenceless.job)!.start_fresh, {
        allowed: false,
        reason: 'retained_evidence_required',
      })
      const partSnapshot = await repository.read(capture.batch.id)
      assert.deepEqual(partSnapshot.jobs.find((job) => job.id === healthy.job)!.start_fresh, {
        allowed: true,
      })
      const history = await readSessionHistory(f.api.pool, f.config, bare.id, evidenceless.job)
      assert.deepEqual(history.session.start_fresh, {
        allowed: false,
        reason: 'retained_evidence_required',
      })

      // The command refuses the same way.
      const current = await f.http(`/batches/${bare.id}`)
      await expect(
        replaceSession(f.api.pool, f.config, bare.id, evidenceless.job, randomUUID(), {
          expected_capture_revision: (current.value as Capture['batch']).revision,
          expected_revision: '1',
          attempt_id: evidenceless.current,
        }),
      ).rejects.toMatchObject({ code: 'retained_evidence_required' })
      const partCapture = await f.http(`/batches/${capture.batch.id}`)
      await expect(
        replaceSession(f.api.pool, f.config, capture.batch.id, attached.job, randomUUID(), {
          expected_capture_revision: (partCapture.value as Capture['batch']).revision,
          expected_revision: '1',
          attempt_id: attached.current,
        }),
      ).rejects.toMatchObject({ code: 'unsupported_processing_input' })
    } finally {
      await f.dispose()
    }
  })

  test('opt-in include_display resolves batch titles, subject labels and live-lot eligibility in bulk while preserving legacy responses', async () => {
    const f = await processingFixture()
    try {
      const capture = await f.seedCapture()
      const live = await sessionChain(f, capture, capture.packetA, [
        { path: ['running', 'failed'], session: 'failed' },
      ])
      const retired = await sessionChain(f, capture, capture.packetB, [
        { path: ['running', 'failed'], session: 'failed' },
      ])
      await f.db.pool.query(
        'INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id) VALUES($1,$2,$3,$4)',
        [capture.batch.id, capture.packetB.id, capture.batch.revision, f.identity.actor],
      )

      const legacy = await list(f, { filter: 'all' })
      validate('AgentSessionList', legacy)
      assert.strictEqual('title' in legacy.batches[0]!, false)
      assert.strictEqual('batch_title' in legacy.sessions[0]!, false)

      const enriched = await list(f, { filter: 'all', include_display: 'true' })
      validate('AgentSessionList', enriched)
      assert.strictEqual(
        enriched.batches.find((item) => item.batch_id === capture.batch.id)?.title,
        'Synthetic manual processing',
      )
      const liveRow = enriched.sessions.find((row) => row.job_id === live.job)!
      assert.strictEqual(liveRow.batch_title, 'Synthetic manual processing')
      assert.strictEqual(liveRow.subject_live_lot, true)
      assert.strictEqual(liveRow.subject_label, 'Packet A')

      const retiredRow = enriched.sessions.find((row) => row.job_id === retired.job)!
      assert.strictEqual(retiredRow.batch_title, 'Synthetic manual processing')
      assert.strictEqual(retiredRow.subject_live_lot, false)
      assert.strictEqual(retiredRow.subject_label, 'Packet B')
    } finally {
      await f.dispose()
    }
  })
})
