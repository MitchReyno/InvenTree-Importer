import { useSystemClock } from '#test/support/clocks.ts'
import { singleProvider } from '../support/agent-settings.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { formedBatch } from '../support/lot-pipeline.ts'
import { processingFixture } from '../support/processing.ts'
import { seedPhoto } from '../support/sessions.ts'
import { pairedCertificates } from '../support/vm-pairing.ts'
import { freePort } from '@invimport/test-kit/io'
import { ownedResources, stoppable } from '@invimport/test-kit/owned'
import { describe } from 'node:test'

useSystemClock()

describe('session-worker', () => {
  type Job = {
    id: string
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

  /**
   * The synthetic session worker, paired with `pairing` when one is given. The worker refuses a
   * pairing whose synthetic route disagrees, so the route is set from the pairing here, once.
   */
  function syntheticWorker(
    fixture: Fixture,
    root: string,
    stateRoot: string,
    pairing?: { pair: string; port: string },
  ) {
    return spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('../../src/agents/session/session-worker-main.ts', import.meta.url)),
      ],
      {
        cwd: fileURLToPath(new URL('../../', import.meta.url)),
        env: {
          ...(pairing ? { INTAKE_VM_PAIR: pairing.pair, INTAKE_VM_PORT: pairing.port } : {}),
          PATH: process.env.PATH,
          HOME: root,
          USER: process.env.USER,
          INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
          INTAKE_AGENT_STATE_ROOT: stateRoot,
          INTAKE_ACTOR_ID: fixture.config.actorId,
          INTAKE_TARGET_ID: fixture.config.targetId,
          INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
          INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
          INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
          INTAKE_SYNTHETIC_ROUTE: pairing ? 'bridge' : 'local',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  }

  /** The session worker on a host profile, whose provider CLIs are both `executable`. */
  function hostWorker(
    fixture: Fixture,
    root: string,
    stateRoot: string,
    executable: string,
    profile: 'native-agent/2' | 'native-agent/3',
  ) {
    return spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('../../src/agents/session/session-worker-main.ts', import.meta.url)),
      ],
      {
        cwd: fileURLToPath(new URL('../../', import.meta.url)),
        env: {
          PATH: process.env.PATH,
          HOME: root,
          USER: process.env.USER,
          INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
          INTAKE_AGENT_WRITER_DATABASE_URL:
            profile === 'native-agent/3' ? fixture.writer.url : undefined,
          INTAKE_AGENT_STATE_ROOT: stateRoot,
          INTAKE_CLAUDE_EXECUTABLE: executable,
          INTAKE_CODEX_EXECUTABLE: executable,
          ANTHROPIC_API_KEY: 'synthetic-only',
          INTAKE_ACTOR_ID: fixture.config.actorId,
          INTAKE_TARGET_ID: fixture.config.targetId,
          INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
          INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
          INTAKE_PROCESSING_PROFILE: profile,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  }

  test(
    'the session worker runs a synthetic session, waits for an answer and resumes with it',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      own(() => fixture.dispose())
      const capture = await fixture.seedCapture()
      const root = await mkdtemp(join(tmpdir(), 'session-worker-test-'))
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = syntheticWorker(
        fixture,
        root,
        stateRoot,
        process.env.INTAKE_VM_PAIR
          ? { pair: process.env.INTAKE_VM_PAIR, port: process.env.INTAKE_VM_PORT! }
          : undefined,
      )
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

      const started = await fixture.http(`/batches/${capture.batch.id}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id],
        stages: ['research'],
      })
      assert.equal(started.status, 202, JSON.stringify(started.value))
      const job = async () =>
        ((await fixture.http(`/batches/${capture.batch.id}/processing`)).value as { jobs: Job[] })
          .jobs[0]

      const waiting = await until(
        job,
        (value) => value?.state === 'waiting_for_user',
        'first turn waits',
      )
      assert.equal(waiting.proposals.length, 1)
      const question = waiting.questions[0]
      assert.equal(question.state, 'open')
      assert.deepEqual(
        question.steps.map((step) => step.id),
        ['left', 'packing'],
      )
      assert.equal(question.steps[0].assumption, 'Treating the lot as one item until answered.')

      const batch = (await fixture.http(`/batches/${capture.batch.id}`)).value as {
        revision: string
      }
      const answered = await fixture.http(
        `/batches/${capture.batch.id}/questions/${question.id}/answers`,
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
      assert.equal(answered.status, 200, JSON.stringify(answered.value))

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
        'SELECT text FROM capture_note WHERE id=$1 AND batch_id=$2',
        [cited.note_id, capture.batch.id],
      )
      assert.equal(original.rowCount, 1)
      assert.equal(
        cited.text_sha256,
        createHash('sha256').update(original.rows[0].text).digest('hex'),
      )
      assert.deepEqual(latest.value.sources, waiting.proposals[0].value.sources)
      const answerItem = await fixture.db.pool.query<{ id: string }>(
        "SELECT id FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='answer' AND payload->>'question_id'=$2",
        [finished.id, question.id],
      )
      assert.equal(answerItem.rowCount, 1)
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
      assert.equal(outbox.rows[0].kind, 'status')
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

  // The VM case above pairs only on a real VM; this runs its paired start everywhere.
  test('a paired synthetic worker starts on the bridge route', { timeout: 60000 }, async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    own(() => fixture.dispose())
    const root = await mkdtemp(join(tmpdir(), 'session-worker-pair-'))
    own(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const stateRoot = join(root, 'state')
    await mkdir(stateRoot, { mode: 0o700 })
    const worker = syntheticWorker(fixture, root, stateRoot, {
      pair: join(root, 'bench-coordinator'),
      port: String(await freePort()),
    })
    let output = ''
    worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
    worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
    own(stoppable(worker))
    const deadline = Date.now() + 40000
    while (
      !output.includes('session supervisor ready') &&
      worker.exitCode === null &&
      Date.now() < deadline
    ) {
      await delay(200)
    }
    assert.ok(output.includes('session supervisor ready'), output)
    assert.ok(!output.includes('session_agent_configuration_required'), output)
  })

  test(
    'three sessions run at once through the real queue while a fourth waits for a slot',
    { timeout: 150000 },
    async (t) => {
      const { existsSync } = await import('node:fs')
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'native-agent/2' })
      own(() => fixture.dispose())
      const capture = await fixture.seedCapture()
      await capture.edit({
        kind: 'add_lot',
        label: 'Packet C',
        note: 'Third packet.',
        part_subject_id: null,
      })
      await capture.edit({
        kind: 'add_lot',
        label: 'Packet D',
        note: 'Fourth packet.',
        part_subject_id: null,
      })
      const { saveAgentSettings } = await import('#/agents/settings.service.ts')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'api_key', model: 'fake-claude-model' },
          session_concurrency: 3,
        }),
      )
      const root = await mkdtemp(join(tmpdir(), 'session-slots-test-'))
      const executable = join(root, 'provider.cjs')
      await writeFile(
        executable,
        "#!/usr/bin/env node\nconst FORCED_MODE = 'hold'\n" +
          (await readFile(new URL('../fixtures/session-agent.cjs', import.meta.url), 'utf8')),
        { mode: 0o700 },
      )
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = hostWorker(fixture, root, stateRoot, executable, 'native-agent/2')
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
      await until(
        async () => output,
        (text) => text.includes('session supervisor ready'),
        'ready',
      )
      const started = await fixture.http(`/batches/${capture.batch.id}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: capture.batch.lots.map((lot) => lot.id),
        stages: ['research'],
      })
      assert.equal(started.status, 202, JSON.stringify(started.value))
      const states = async () =>
        (
          await fixture.db.pool.query<{ session_state: string; job: string }>(
            `SELECT s.session_state, a.job_id AS job FROM agent_session s
           JOIN processing_attempt a ON a.id=s.attempt_id ORDER BY s.queued_at, s.attempt_id`,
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
      assert.equal(still.filter((row) => row.session_state === 'running').length, 3)
      const slots = await fixture.db.pool.query(
        'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
      )
      assert.equal(slots.rowCount, 3)

      const releaseJob = (job: string) => writeFile(join(stateRoot, 'sessions', job, 'release'), '')
      const running = settled.filter((row) => row.session_state === 'running')
      await releaseJob(running[0].job)
      const waiting = settled.find((row) => row.session_state === 'queued')!
      await until(
        async () => (await states()).find((row) => row.job === waiting.job)?.session_state,
        (value) => value === 'running',
        'the fourth session starts once a slot frees',
      )
      for (const row of settled) {
        if (!existsSync(join(stateRoot, 'sessions', row.job, 'release'))) {
          await releaseJob(row.job)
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
      assert.equal(free.rowCount, 0)
    },
  )

  test(
    'a host stage worker runs a lead it queued, a two-lot Research group and Images lots',
    { timeout: 150000 },
    async (t) => {
      const own = ownedResources(t)
      const batch = await formedBatch(t, {
        stageInputs: true,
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
          (await readFile(new URL('../fixtures/session-agent.cjs', import.meta.url), 'utf8')),
        { mode: 0o700 },
      )
      const stateRoot = join(root, 'state')
      await mkdir(stateRoot, { mode: 0o700 })
      const worker = hostWorker(fixture, root, stateRoot, executable, 'native-agent/3')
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
