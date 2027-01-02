import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { setBatchPause } from '#/agents/pause.service.ts'

import { ageNotices, publishFacts } from '#test/support/value-notices.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { formedLotSessions } from '#test/support/lot-sessions.ts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { until } from '@invimport/test-kit/io'
import { ownedResources, stoppable } from '@invimport/test-kit/owned'
import { edit } from '#test/support/batch-routes.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { backendPid, observeAnyBlocked } from '#test/support/pg-locks.ts'

useSystemClock()

describe('session-worker', () => {
  type Job = {
    id: string
    stage: string
    subject_id: string | null
    revision: string
    state: string
    attempt_id: string
    input_sha256: string
    proposals: {
      value: {
        sources: { kind: string; note_id?: string; text_sha256?: string }[]
        relies_on?: { sources: { kind: string; inbox_item_id?: string }[] }
      }
    }[]
    questions: {
      id: string
      state: string
      revision: string
      steps: { id: string; assumption: string }[]
    }[]
  }

  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** The session worker with scripted agents. */
  function syntheticWorker(fixture: Fixture, root: string, stateRoot: string) {
    return spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./session-worker-main.ts', import.meta.url))],
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        env: {
          PATH: process.env.PATH,
          HOME: root,
          USER: process.env.USER,
          INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
          INTAKE_AGENT_STATE_ROOT: stateRoot,
          INTAKE_ACTOR_ID: fixture.config.actorId,
          INTAKE_TARGET_ID: fixture.config.targetId,
          INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
          INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
          INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  }

  /** The session worker on the host profile, whose provider CLIs are both `executable`. */
  function hostWorker(fixture: Fixture, root: string, stateRoot: string, executable: string) {
    return spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./session-worker-main.ts', import.meta.url))],
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        env: {
          PATH: process.env.PATH,
          HOME: root,
          USER: process.env.USER,
          INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
          INTAKE_AGENT_WRITER_DATABASE_URL: fixture.writer.url,
          INTAKE_AGENT_STATE_ROOT: stateRoot,
          INTAKE_CLAUDE_EXECUTABLE: executable,
          INTAKE_CODEX_EXECUTABLE: executable,
          ANTHROPIC_API_KEY: 'synthetic-only',
          INTAKE_ACTOR_ID: fixture.config.actorId,
          INTAKE_TARGET_ID: fixture.config.targetId,
          INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
          INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
          INTAKE_PROCESSING_PROFILE: 'native-agent/3',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  }

  test(
    'the session worker runs a synthetic Research session, waits for an answer and resumes with it',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      // Match has cleared the lot, so its Research is queued.
      const { fixture, batchId, lot } = await formedBatch(t)
      const led = await lot('led 0603 red')
      // The lot's Images session asks the same question, and only the first to ask waits on it.
      const { jobs } = (await fixture.http(`/batches/${batchId}/processing`)).value as {
        jobs: Job[]
      }
      const images = jobs.find((item) => item.stage === 'images' && item.subject_id === led.id)!
      const cancelled = await fixture.http(
        `/batches/${batchId}/processing/${images.id}/cancellation`,
        { expected_revision: images.revision, attempt_id: images.attempt_id },
      )
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
      const root = await mkdtemp(join(tmpdir(), 'session-worker-test-'))
      own(() => rm(root, { recursive: true, force: true }))
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = syntheticWorker(fixture, root, stateRoot)
      let output = ''
      worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
      worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
      own(stoppable(worker))
      const until = async <T>(
        read: () => Promise<T>,
        done: (value: T) => boolean,
        label: string,
      ) => {
        const deadline = Date.now() + 40000
        let value = await read()
        while (!done(value) && Date.now() < deadline && worker.exitCode === null) {
          await delay(200)
          value = await read()
        }
        assert.ok(done(value), `${label}: ${JSON.stringify(value)}\n${output}`)
        return value
      }
      await until(
        async () => output,
        (text) => text.includes('session supervisor ready'),
        'ready',
      )

      const job = async () =>
        ((await fixture.http(`/batches/${batchId}/processing`)).value as { jobs: Job[] }).jobs.find(
          (item) => item.stage === 'research' && item.subject_id === led.id,
        )!
      const waiting = await until(
        job,
        (value) => value?.state === 'waiting_for_user',
        'first turn waits',
      )
      assert.strictEqual(waiting.proposals.length, 1)
      const question = waiting.questions[0]
      assert.strictEqual(question.state, 'open')
      assert.deepEqual(
        question.steps.map((step) => step.id),
        ['left', 'packing'],
      )
      assert.strictEqual(
        question.steps[0].assumption,
        'Treating the lot as one item until answered.',
      )

      const batch = (await fixture.http(`/batches/${batchId}`)).value as {
        revision: string
      }
      const answered = await fixture.http(
        `/batches/${batchId}/questions/${question.id}/answers`,
        {
          schema_version: 'bench-intake-answer/2',
          expected_question_revision: question.revision,
          expected_capture_revision: batch.revision,
          attempt_id: waiting.attempt_id,
          input_sha256: waiting.input_sha256,
          steps: [
            { step_id: 'left', value: { kind: 'number', value: '12', basis: 'counted' } },
            { step_id: 'packing', value: { kind: 'choice', other: 'In a tube' } },
          ],
        },
        randomUUID(),
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))

      const finished = await until(
        job,
        (value) => value?.state === 'ready' && value.proposals.length === 2,
        'resumed turn finishes',
      )
      const latest = finished.proposals.find((proposal) =>
        proposal.value.relies_on?.sources.some((source) => source.kind === 'inbox_item'),
      )
      assert.ok(latest, 'the resumed proposal relies on the answer it read')
      const cited = waiting.proposals[0].value.sources.find((source) => source.kind === 'note')
      assert.ok(cited?.note_id)
      const original = await fixture.db.pool.query<{ text: string }>(
        `SELECT text FROM capture_note WHERE id=$1 AND batch_id=$2
         UNION ALL SELECT text FROM media_evidence_note WHERE id=$1 AND batch_id=$2`,
        [cited.note_id, batchId],
      )
      assert.strictEqual(original.rowCount, 1)
      assert.strictEqual(
        cited.text_sha256,
        createHash('sha256').update(original.rows[0].text).digest('hex'),
      )
      assert.deepEqual(latest.value.sources, waiting.proposals[0].value.sources)
      const answerItem = await fixture.db.pool.query<{ id: string }>(
        "SELECT id FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='answer' AND payload->>'question_id'=$2",
        [finished.id, question.id],
      )
      assert.strictEqual(answerItem.rowCount, 1)
      assert.ok(
        latest.value.relies_on?.sources.some(
          (source) =>
            source.kind === 'inbox_item' && source.inbox_item_id === answerItem.rows[0].id,
        ),
      )

      const outbox = await fixture.db.pool.query<{ kind: string }>(
        'SELECT kind FROM agent_session_outbox WHERE session_id=$1 ORDER BY seq',
        [waiting.attempt_id],
      )
      // The resumed turn's status line may fall inside the status rate limit, so it is optional.
      assert.strictEqual(outbox.rows[0].kind, 'status')
      assert.deepEqual(
        outbox.rows.map((row) => row.kind).filter((kind) => kind !== 'status'),
        ['proposal', 'question', 'proposal'],
      )
      const session = await fixture.db.pool.query<{
        session_state: string
        capability_sha256: Buffer | null
      }>('SELECT session_state,capability_sha256 FROM agent_session WHERE attempt_id=$1', [
        waiting.attempt_id,
      ])
      assert.deepEqual(session.rows[0], { session_state: 'finished', capability_sha256: null })
    },
  )

  test(
    'a session still queued when its worker is killed is started by the next one',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      const { fixture, batchId, lot, successors } = await formedBatch(t)
      const led = await lot('led 0603 red')
      const attempts = (await successors(led.id)).map((row) => row.attempt_id)
      const root = await mkdtemp(join(tmpdir(), 'session-worker-killed-'))
      own(() => rm(root, { recursive: true, force: true }))
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const turns = async () =>
        (
          await fixture.db.pool.query<{ turns: number }>(
            'SELECT sum(turn_count)::int AS turns FROM agent_session WHERE attempt_id=ANY($1)',
            [attempts],
          )
        ).rows[0].turns
      const start = async () => {
        const worker = syntheticWorker(fixture, root, stateRoot)
        own(stoppable(worker))
        let output = ''
        worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
        worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
        await until(
          'the worker is ready',
          async () => output,
          (text) => text.includes('session supervisor ready') || worker.exitCode !== null,
        )
        assert.include(output, 'session supervisor ready')
        return worker
      }

      // Paused, so the first worker leaves every session of the batch queued.
      await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
      const first = await start()
      await delay(1_500)
      const killed = once(first, 'exit')
      first.kill('SIGKILL')
      await killed
      assert.strictEqual(await turns(), 0)

      await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
      await start()
      await until('both sessions ran', turns, (count) => count === attempts.length)
    },
  )

  test(
    'a cancelled pass is tried again, and a failure once started stops the worker with its own code',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      const { fixture } = await formedBatch(t)
      const root = await mkdtemp(join(tmpdir(), 'session-passes-'))
      own(() => rm(root, { recursive: true, force: true }))
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = syntheticWorker(fixture, root, stateRoot)
      let output = ''
      worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
      worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
      own(stoppable(worker))
      const reached = (what: string, done: () => boolean) =>
        until(what, () => output, done, { timeoutMs: 40_000 }).catch((error: unknown) => {
          throw new Error(output, { cause: error })
        })
      await reached('ready', () => output.includes('session supervisor ready'))

      /** The worker's whole log records of an event so far. */
      const records = (event: string) =>
        output
          .slice(0, output.lastIndexOf('\n') + 1)
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as { event?: string; code?: string; step?: string })
          .filter((record) => record.event === event)

      // Dispatch and wake both read the commands, so one waits here until its statement is cancelled.
      const holder = await fixture.db.pool.connect()
      own(async () => holder.release(true))
      await holder.query('BEGIN')
      await holder.query('LOCK TABLE command IN ACCESS EXCLUSIVE MODE')
      const pid = await backendPid(holder)
      await observeAnyBlocked(fixture.db.pool, pid)
      await fixture.db.pool.query(
        `SELECT pg_cancel_backend(pid) FROM pg_stat_activity
         WHERE datname=current_database() AND $1::integer=ANY(pg_blocking_pids(pid))`,
        [pid],
      )
      const retried = () => records('session_worker_step_retrying')[0]?.step
      await reached('the step is retried', () => retried() !== undefined)
      await holder.query('ROLLBACK')
      await reached('the same step recovers', () =>
        records('session_worker_step_recovered').some(({ step }) => step === retried()),
      )
      assert.isNull(worker.exitCode, output)

      // A table gone from under the worker is no brief failure.
      await fixture.db.pool.query('ALTER TABLE command RENAME TO command_gone')
      // Its last output can arrive after it has exited.
      // TODO(#1959): the worker sometimes goes on past this wait.
      await reached(
        'the worker stops',
        () => worker.exitCode !== null && records('session_agent_stopped').length > 0,
      )
      const [stopped] = records('session_agent_stopped')
      assert.strictEqual(stopped?.code, 'session_agent_failed', output)
    },
  )

  test(
    'a finished lead is woken by an override only once the edits have settled',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      const batch = await formedBatch(t)
      const { fixture } = batch
      const led = await ledLot(batch)
      await publishFacts(batch, led, { quantity: '500' })
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1",
        [batch.leadAttempt],
      )
      const root = await mkdtemp(join(tmpdir(), 'session-settling-'))
      own(() => rm(root, { recursive: true, force: true }))
      // The lead's own working directory, as its earlier turns left it.
      const worker = syntheticWorker(fixture, root, batch.deps.host.stateRoot)
      let output = ''
      worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
      worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
      own(stoppable(worker))

      /** The lead's state, and how many of its override items it has yet to acknowledge. */
      const read = async () =>
        (
          await fixture.db.pool.query<{ state: string; unread: number }>(
            `SELECT s.session_state AS state, (
               SELECT count(*)::int FROM agent_session_inbox i
               WHERE i.session_lineage_id=$2 AND i.idempotency_key LIKE 'override:%'
                 AND i.seq > COALESCE((SELECT acked_seq FROM agent_session_cursor
                   WHERE session_lineage_id=$2), 0)) AS unread
             FROM agent_session s WHERE s.attempt_id=$1`,
            [batch.leadAttempt, batch.leadJob],
          )
        ).rows[0]
      const until = async (done: (lead: Awaited<ReturnType<typeof read>>) => boolean) => {
        const deadline = Date.now() + 40000
        let lead = await read()
        while (!done(lead) && Date.now() < deadline && worker.exitCode === null) {
          await delay(200)
          lead = await read()
        }
        assert.ok(done(lead), `${JSON.stringify(lead)}\n${output}`)
      }

      // It first reads what forming the batch left it, so only the override is pending below.
      await until(() => output.includes('session supervisor ready'))
      await until((lead) => lead.state === 'finished')
      await edit(fixture, batch.batchId, {
        kind: 'lot',
        id: led.lot.id,
        quantity: { mode: 'set', value: '480' },
      })
      assert.strictEqual((await read()).unread, 1)
      // Several of the worker's passes, one a second.
      await delay(4000)
      assert.deepEqual(await read(), { state: 'finished', unread: 1 })
      await ageNotices(batch, batch.leadJob, 61)
      await until((lead) => lead.state === 'finished' && lead.unread === 0)
    },
  )

  test(
    'three sessions run at once through the real queue while a fourth waits for a slot',
    { timeout: 150000 },
    async (t) => {
      const { existsSync } = await import('node:fs')
      const own = ownedResources(t)
      // Queued before the worker starts, so its own claim, which leaves a lot unsealed while no
      // slot is free, does not take the fourth.
      const { fixture, sessions } = await formedLotSessions(t, {
        profileId: 'native-agent/3',
        count: 4,
        selection: { provider: 'claude', authentication: 'api_key', model: 'fake-claude-model' },
        sessionConcurrency: 3,
      })
      const root = await mkdtemp(join(tmpdir(), 'session-slots-test-'))
      own(() => rm(root, { recursive: true, force: true }))
      const executable = join(root, 'provider.cjs')
      await writeFile(
        executable,
        "#!/usr/bin/env node\nconst FORCED_MODE = 'hold'\n" +
          (await readFile(
            new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url),
            'utf8',
          )),
        { mode: 0o700 },
      )
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = hostWorker(fixture, root, stateRoot, executable)
      let output = ''
      worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
      worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
      own(stoppable(worker))
      const until = async <T>(
        read: () => Promise<T>,
        done: (value: T) => boolean,
        label: string,
      ) => {
        const deadline = Date.now() + 60000
        let value = await read()
        while (!done(value) && Date.now() < deadline && worker.exitCode === null) {
          await delay(200)
          value = await read()
        }
        assert.ok(done(value), `${label}: ${JSON.stringify(value)}\n${output}`)
        return value
      }
      // A host session's directory is named for its job, not its lineage as in the VM.
      const jobs = new Map(sessions.map((session) => [session.attempt, session.job]))
      const states = async () =>
        (
          await fixture.db.pool.query<{ session_state: string; attempt: string }>(
            `SELECT session_state, attempt_id AS attempt FROM agent_session
             WHERE attempt_id = ANY($1::uuid[]) ORDER BY queued_at, attempt_id`,
            [[...jobs.keys()]],
          )
        ).rows
      const settled = await until(
        states,
        (rows) =>
          rows.length === 4 &&
          rows.filter((row) => row.session_state === 'running').length === 3 &&
          rows.filter((row) => row.session_state === 'queued').length === 1,
        'three running, one queued',
      )
      await delay(1500)
      const still = await states()
      assert.strictEqual(still.filter((row) => row.session_state === 'running').length, 3)
      const slots = await fixture.db.pool.query(
        'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
      )
      assert.strictEqual(slots.rowCount, 3)

      // A session is `running` before the worker has made its directory.
      const release = async (attempt: string) => {
        const directory = join(stateRoot, 'sessions', jobs.get(attempt)!)
        await until(
          async () => existsSync(directory),
          (exists) => exists,
          'the session has its directory',
        )
        await writeFile(join(directory, 'release'), '')
      }
      const running = settled.filter((row) => row.session_state === 'running')
      await release(running[0].attempt)
      const waiting = settled.find((row) => row.session_state === 'queued')!
      await until(
        async () => (await states()).find((row) => row.attempt === waiting.attempt)?.session_state,
        (value) => value === 'running',
        'the fourth session starts once a slot frees',
      )
      for (const row of settled) {
        if (!existsSync(join(stateRoot, 'sessions', jobs.get(row.attempt)!, 'release'))) {
          await release(row.attempt)
        }
      }
      await until(
        states,
        (rows) => rows.every((row) => row.session_state === 'finished'),
        'all four finish',
      )
      const free = await fixture.db.pool.query(
        'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
      )
      assert.strictEqual(free.rowCount, 0)
    },
  )

  test(
    'a host stage worker runs a lead it queued, a two-lot Research group and Images lots',
    { timeout: 150000 },
    async (t) => {
      const own = ownedResources(t)
      const batch = await formedBatch(t, {
        profileId: 'native-agent/3',
        lotsPerSession: { research: 2, images: 1 },
      })
      const { fixture } = batch
      const capture = await fixture.seedCapture()
      // Decoded a minute ago, so the worker's own Examine pass finds it past the quiet period.
      await seedPhoto(fixture, capture.batch.id, { width: 320, height: 240 }, 'Tray', 60)

      const root = await mkdtemp(join(tmpdir(), 'session-host-stages-'))
      own(() => rm(root, { recursive: true, force: true }))
      const executable = join(root, 'provider.cjs')
      await writeFile(
        executable,
        '#!/usr/bin/env node\n' +
          (await readFile(
            new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url),
            'utf8',
          )),
        { mode: 0o700 },
      )
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = hostWorker(fixture, root, stateRoot, executable)
      let output = ''
      worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
      worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
      own(stoppable(worker))

      const sessions = async () =>
        (
          await fixture.db.pool.query<{
            stage: string
            state: string
            jobs: number
            input: string
          }>(
            `SELECT j.stage, s.session_state AS state,
               (SELECT count(*)::int FROM processing_attempt_lot m WHERE m.attempt_id=a.id) AS jobs,
               convert_from(i.manifest_bytes,'UTF8')::jsonb->>'schema_version' AS input
             FROM agent_session s JOIN processing_attempt a ON a.id=s.attempt_id
             JOIN processing_job j ON j.id=a.job_id JOIN processing_input i ON i.id=a.input_id
             WHERE a.id<>$1 AND a.profile_id='native-agent/3' ORDER BY j.stage, a.id`,
            [batch.leadAttempt],
          )
        ).rows
      const deadline = Date.now() + 90000
      let rows = await sessions()
      while (
        !(rows.length === 4 && rows.every((row) => row.state === 'finished')) &&
        worker.exitCode === null &&
        Date.now() < deadline
      ) {
        await delay(200)
        rows = await sessions()
      }
      const finished = { state: 'finished', input: 'bench-intake-input/7' }
      assert.deepEqual(
        rows.map((row) => ({ ...row })),
        [
          { stage: 'examine', jobs: 1, ...finished },
          { stage: 'images', jobs: 1, ...finished },
          { stage: 'images', jobs: 1, ...finished },
          { stage: 'research', jobs: 2, ...finished },
        ],
        output,
      )
    },
  )
})
