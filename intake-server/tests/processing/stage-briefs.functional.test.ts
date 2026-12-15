import { useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { failOnWarnings } from '#test/support/logs.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { processingFixture } from '#test/support/processing.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { ownedResources, stoppable } from '@invimport/test-kit/owned'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { describe } from 'node:test'
import { discardLog } from '#/events/log.ts'

useSystemClock()

describe('stage-briefs', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** Ready long enough ago that the worker's Examine sweep doesn't wait out its quiet period. */
  const READY_SECONDS_AGO = 60
  /** How long a worker may take to reach a state the test waits for. */
  const WAIT_MS = 90_000
  /** How long a stopping worker may take to drain before it is killed. */
  const STOP_GRACE_MS = 15_000

  /** A photo whose note scripts what the synthetic lead sees in it. */
  async function notedPhoto(fixture: Fixture, batchId: string, label: string, note: string) {
    const photo = await seedPhoto(
      fixture,
      batchId,
      { width: 768, height: 512 },
      label,
      READY_SECONDS_AGO,
    )
    await fixture.db.pool.query(
      'INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id) VALUES($1,$2,$3,1,$4,$5)',
      [randomUUID(), batchId, photo.evidence, note, fixture.identity.actor],
    )
  }

  /** A worker's home and private state root, kept across its restarts as a deployment keeps them. */
  async function workerRoot() {
    const root = await mkdtemp(join(tmpdir(), 'stage-briefs-process-'))
    await mkdir(join(root, 'state'), { mode: 0o700 })
    return root
  }

  /** A session worker child for the fixture's actor; `stop` sends SIGTERM and waits for its exit. */
  async function startWorker(
    fixture: Fixture,
    root: string,
    route: 'local' | 'bridge',
    extraEnv: Record<string, string> = {},
  ) {
    const stateRoot = join(root, 'state')
    const worker = spawn(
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
          INTAKE_AGENT_WRITER_DATABASE_URL: fixture.writer.url,
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
          INTAKE_AGENT_STATE_ROOT: stateRoot,
          INTAKE_ACTOR_ID: fixture.config.actorId,
          INTAKE_TARGET_ID: fixture.config.targetId,
          INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
          INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
          INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
          INTAKE_SYNTHETIC_ROUTE: route,
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let output = ''
    worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
    worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
    // Settles on exit, or on a spawn failure, which emits `error` and no `exit`.
    const exited = new Promise<void>((resolve) => {
      worker.once('exit', () => resolve())
      worker.once('error', () => resolve())
    })

    const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean, label: string) => {
      const deadline = Date.now() + WAIT_MS
      let value = await read()
      while (!done(value) && Date.now() < deadline && worker.exitCode === null) {
        await delay(250)
        value = await read()
      }
      assert.ok(done(value), `${label}: ${JSON.stringify(value)}\n${output}`)
      return value
    }

    const stop = stoppable(worker, STOP_GRACE_MS)

    /** The worker's exit, within `WAIT_MS`, with everything it wrote. */
    const exit = async () => {
      const ended = await Promise.race([exited.then(() => true), delay(WAIT_MS).then(() => false)])
      assert.ok(ended, `the worker exits: ${output}`)
      return { code: worker.exitCode, output }
    }

    return { until, stop, exit }
  }

  /** Each Research and Images job of a lot, by its label, with its sealed input version. */
  async function successors(fixture: Fixture, batchId: string, label: string) {
    const rows = await fixture.db.pool.query<{
      stage: string
      session_state: string
      attempt_id: string
      input_bytes: Buffer
      input_digest: Buffer
    }>(
      `SELECT j.stage,s.session_state,a.id AS attempt_id,i.manifest_bytes AS input_bytes,
       i.manifest_digest AS input_digest
     FROM processing_job j JOIN capture_subject c ON c.id=j.subject_id
     JOIN processing_attempt a ON a.id=j.current_attempt_id
     JOIN processing_input i ON i.id=a.input_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE j.batch_id=$1 AND c.label=$2 AND j.stage IN ('research','images') ORDER BY j.stage`,
      [batchId, label],
    )
    return rows.rows.map((row) => ({
      stage: row.stage,
      sessionState: row.session_state,
      attemptId: row.attempt_id,
      version: decodeSessionInput(row.input_bytes, row.input_digest).schema_version,
    }))
  }

  /** The kinds a job's attempts published, in order. */
  async function publishedKinds(fixture: Fixture, batchId: string, stage: string) {
    const rows = await fixture.db.pool.query<{ kind: string }>(
      `SELECT convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' AS kind
     FROM processing_proposal p JOIN processing_attempt a ON a.id=p.attempt_id
     JOIN processing_job j ON j.id=a.job_id JOIN processing_message m ON m.id=p.message_id
     WHERE j.batch_id=$1 AND j.stage=$2 ORDER BY a.number, m.sequence`,
      [batchId, stage],
    )
    return rows.rows.map((row) => row.kind)
  }

  async function leadVersion(fixture: Fixture, batchId: string) {
    const lead = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
      `SELECT i.manifest_bytes,i.manifest_digest FROM processing_job j
     JOIN processing_attempt a ON a.id=j.current_attempt_id
     JOIN processing_input i ON i.id=a.input_id WHERE j.batch_id=$1 AND j.stage='examine'`,
      [batchId],
    )
    const row = lead.rows[0]
    return row ? decodeSessionInput(row.manifest_bytes, row.manifest_digest).schema_version : null
  }

  test(
    'under the switch a worker’s fake Research session starts from its sealed brief and identifies the lot',
    { timeout: 180000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      own(() => fixture.dispose())
      // The in-test API and the worker both select the local synthetic route, and the API runs Match's
      // sweep as `main.ts` does, so the lot's search settles and its successors queue.
      fixture.config.syntheticRoute = 'local'
      await fixture.stop()
      await fixture.start({
        matchSweep: { reader: undefined, log: failOnWarnings() },
      })
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      await notedPhoto(fixture, batchId, 'Tray', '16 MHz crystal')
      const start = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id],
        stages: ['images'],
      })
      assert.equal(start.status, 409)
      assert.equal((start.value as { code: string }).code, 'match_waiting')
      const root = await workerRoot()
      own(() => rm(root, { recursive: true, force: true }))
      const worker = await startWorker(fixture, root, 'local')
      own(() => worker.stop())

      // The worker's sweep starts a `/7` lead, which forms the lot. Its identity names no strong
      // key, so Match has Research identify the lot first while Images waits. Research reads its
      // brief, asks its quantity question and publishes an unresolved amendment, which the worker's
      // writer loop turns into the operator's match question.
      const asked = await worker.until(
        async () =>
          (
            await fixture.db.pool.query<{ kind: string }>(
              `SELECT q.kind FROM processing_match_question q JOIN processing_match m ON m.lot_id=q.lot_id
             WHERE m.batch_id=$1 AND q.state='open'`,
              [batchId],
            )
          ).rows,
        (found) => found.length === 1,
        'the writer loop asks the operator about the unresolved identification',
      )
      assert.equal(asked[0].kind, 'unresolved')
      // Research has run its turn; Match now holds it, queued without a slot, for the answer.
      const [research] = await worker.until(
        () => successors(fixture, batchId, '16 mhz crystal'),
        (rows) =>
          rows.length === 1 &&
          rows[0].stage === 'research' &&
          ['waiting_input', 'queued'].includes(rows[0].sessionState),
        'Research settles its turn after Match publishes the question',
      )
      assert.equal(await leadVersion(fixture, batchId), 'bench-intake-input/7')
      assert.equal(research.version, 'bench-intake-input/7')

      const status = await fixture.db.pool.query<{ text: string }>(
        `SELECT payload->>'text' AS text FROM agent_session_outbox
       WHERE session_id=$1 AND kind='status' ORDER BY seq LIMIT 1`,
        [research.attemptId],
      )
      assert.match(status.rows[0].text, /^Read the brief at revision \d+: \d+ entries$/)
      const kept = await fixture.db.pool.query(
        'SELECT 1 FROM processing_brief_view WHERE attempt_id=$1',
        [research.attemptId],
      )
      assert.equal(kept.rowCount, 1)
      const questions = await fixture.db.pool.query(
        'SELECT 1 FROM processing_question WHERE batch_id=$1',
        [batchId],
      )
      assert.equal(questions.rowCount, 1)
      // The lead formed the lot without a count and published Examine's typed identity, and
      // Research published its identify-mode amendment, both accepted.
      assert.deepEqual(await publishedKinds(fixture, batchId, 'examine'), ['examine-identity/1'])
      assert.deepEqual(await publishedKinds(fixture, batchId, 'research'), ['research-identity/1'])
      const formed = await fixture.db.pool.query<{ command: { tool: string } }>(
        `SELECT convert_from(command_bytes,'UTF8')::jsonb AS command FROM capture_revision
       WHERE batch_id=$1 AND agent_session_id IS NOT NULL`,
        [batchId],
      )
      const lotCommands = formed.rows.filter((row) => row.command.tool === 'propose_lot')
      assert.equal(lotCommands.length, 1)
      assert.ok(!('estimated_quantity' in lotCommands[0].command))
    },
  )

  test(
    'a retained /6 lead keeps queueing /6 successors after its local worker restarts',
    { timeout: 240000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      own(() => fixture.dispose())
      const root = await workerRoot()
      own(() => rm(root, { recursive: true, force: true }))
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      await notedPhoto(fixture, batchId, 'Tray', '16 MHz crystal')
      await triggerExamine(fixture.writer.pool, fixture.config, {
        log: discardLog(systemClock),
        quietMs: 0,
      })
      const before = await startWorker(fixture, root, 'local')
      own(() => before.stop())
      await before.until(
        () => successors(fixture, batchId, '16 mhz crystal'),
        (found) => found.length === 2 && found.every((row) => row.sessionState === 'waiting_input'),
        'the `/6` lead’s successors run and wait for their answers',
      )
      assert.equal(await leadVersion(fixture, batchId), 'bench-intake-input/6')
      // A `/6` lead and its lot sessions keep publishing `/5` proposals.
      assert.deepEqual(await publishedKinds(fixture, batchId, 'examine'), [
        'bench-intake-proposal/5',
      ])
      assert.deepEqual(await publishedKinds(fixture, batchId, 'research'), [
        'bench-intake-proposal/5',
      ])
      await before.stop()

      // The local worker restarts and new evidence reaches the retained lead.
      fixture.config.syntheticRoute = 'local'
      // Read from the label, since a note delivered after sealing is not citable (#389).
      await seedPhoto(
        fixture,
        batchId,
        { width: 768, height: 512 },
        '10k resistor',
        READY_SECONDS_AGO,
      )
      const after = await startWorker(fixture, root, 'local')
      own(() => after.stop())
      const queued = await after.until(
        () => successors(fixture, batchId, '10k resistor'),
        (found) => found.length === 2,
        'the retained lead queues the new lot’s successors',
      )
      assert.equal(await leadVersion(fixture, batchId), 'bench-intake-input/6')
      assert.deepEqual(
        queued.map((row) => [row.stage, row.version]),
        [
          ['images', 'bench-intake-input/6'],
          ['research', 'bench-intake-input/6'],
        ],
      )
    },
  )

  test('a paired synthetic worker creates /6 leads and leaves a sealed local /7 lead for its worker', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    own(() => fixture.dispose())
    const root = await workerRoot()
    own(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const local = await fixture.seedCapture()
    await notedPhoto(fixture, local.batch.id, 'Local tray', '16 MHz crystal')
    await triggerExamine(
      fixture.writer.pool,
      { ...fixture.config, syntheticRoute: 'local' },
      { log: discardLog(systemClock), quietMs: 0 },
    )
    assert.equal(await leadVersion(fixture, local.batch.id), 'bench-intake-input/7')
    const bridged = await fixture.seedCapture()
    await notedPhoto(fixture, bridged.batch.id, 'Paired tray', '10k resistor')
    const worker = await startWorker(fixture, root, 'bridge', {
      INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
      INTAKE_VM_PORT: String(await freePort()),
    })
    own(() => worker.stop())
    await worker.until(
      () => leadVersion(fixture, bridged.batch.id),
      (version) => version === 'bench-intake-input/6',
      'paired worker sealed a bridge lead',
    )
    const localState = await fixture.db.pool.query(
      `SELECT s.turn_count::text, s.session_state,
       EXISTS (SELECT 1 FROM agent_slot WHERE attempt_id=s.attempt_id) AS held
     FROM agent_session s JOIN processing_job j ON j.current_attempt_id=s.attempt_id
     WHERE j.batch_id=$1 AND j.stage='examine'`,
      [local.batch.id],
    )
    assert.deepEqual(localState.rows, [{ turn_count: '0', session_state: 'queued', held: false }])
  })

  test(
    'a worker paired to the VM bridge refuses the switch before it touches any session',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      own(() => fixture.dispose())
      const capture = await fixture.seedCapture()
      await notedPhoto(fixture, capture.batch.id, 'Tray', '16 MHz crystal')
      const root = await workerRoot()
      own(() => rm(root, { recursive: true, force: true }))
      // The pairing names a bridge the worker would start; the switch is refused first.
      const worker = await startWorker(fixture, root, 'local', {
        INTAKE_VM_PAIR: join(root, 'pair'),
        INTAKE_VM_PORT: '45999',
      })
      own(() => worker.stop())
      const { code, output } = await worker.exit()
      assert.equal(code, 1)
      assert.match(output, /session_agent_configuration_required/)
      // Nothing was recovered, queued or started for the batch.
      const jobs = await fixture.db.pool.query('SELECT 1 FROM processing_job WHERE batch_id=$1', [
        capture.batch.id,
      ])
      assert.equal(jobs.rowCount, 0)

      // The control: the same pairing without the switch gets past that check to the bridge,
      // which this unpaired fixture can't start, so it stops for another reason.
      const control = await startWorker(fixture, root, 'bridge', {
        INTAKE_VM_PAIR: join(root, 'pair'),
        INTAKE_VM_PORT: '45999',
      })
      own(() => control.stop())
      const unpaired = await control.exit()
      assert.equal(unpaired.code, 1)
      assert.doesNotMatch(unpaired.output, /session_agent_configuration_required/)

      // The stage profile runs `/7` in the VM, so its paired worker takes the switch and also
      // stops only at the bridge this fixture can't start.
      const stage = await startWorker(fixture, root, 'local', {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
        INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventory.example.com',
        INTAKE_VM_PAIR: join(root, 'pair'),
        INTAKE_VM_PORT: '45999',
      })
      own(() => stage.stop())
      const staged = await stage.exit()
      assert.equal(staged.code, 1)
      assert.doesNotMatch(staged.output, /session_agent_configuration_required/)
    },
  )
})
