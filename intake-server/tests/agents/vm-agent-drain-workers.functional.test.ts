import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { processingFixture } from '#test/support/processing.ts'
import { ownedResources, type Own } from '@invimport/test-kit/owned'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { lotSession } from '#test/support/sessions.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { submitSessionInbox, pendingSessionInbox } from '#/agents/tools/inbox.service.ts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { offerGuest } from '#test/support/vm-lanes.ts'
import { transaction } from '#/db/database.ts'
import { requireDrainComplete, retainedVmWork } from '#/agents/vm-drain.service.ts'
import { runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { cancelProcessing, startProcessing } from '#/processing/jobs/jobs.service.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import { recoverHeldCapacity } from '#/agents/held-capacity.service.ts'

useSystemClock()

describe('vm-agent-drain-workers', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>
  type Capture = Awaited<ReturnType<Fixture['seedCapture']>>

  const PACKAGE = fileURLToPath(new URL('../../', import.meta.url))
  /** Models the earlier build in a child by disabling the drain feature. */
  const DISABLED_BUILD = fileURLToPath(
    new URL('../support/workers/drain-disabled-build.ts', import.meta.url),
  )

  const VM3_PROFILE = {
    id: 'shared-vm-agent/3' as const,
    agent: { provider: 'claude' as const, authentication: 'subscription' as const, model: 'haiku' },
    settingsRevision: '1',
  }

  /** What a tool-worker relay's paired supervisor says when it connects. */
  const TOOL_GUEST_GREETING = {
    ready: protocol,
    reapProof: true,
    terminalProbe: true,
    builtinTools: true,
    evidenceFiles: true,
    evidenceRelease: 1,
    turnPolicy: true,
    claudeSubscription: true,
    codexSubscription: false,
    providerStatus: false,
  }

  interface Child {
    exited: Promise<[number | null, NodeJS.Signals | null]>
    output: () => string
    stop: () => Promise<void>
  }

  /** Starts a real entry point; with `enabled`, as the switch-on build. */
  function startChild(
    own: Own,
    entry: string,
    env: Record<string, string | undefined>,
    enabled: boolean,
  ): Child {
    const imports = ['--import', 'tsx', ...(enabled ? [] : ['--import', DISABLED_BUILD])]
    const child = spawn(process.execPath, [...imports, entry], {
      cwd: PACKAGE,
      env: { PATH: process.env.PATH, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
    child.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
    const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        const timer = setTimeout(() => child.kill('SIGKILL'), 45_000)
        await exited
        clearTimeout(timer)
      }
    }
    own(stop)
    return { exited, output: () => output, stop }
  }

  function scope(fixture: Fixture) {
    return {
      INTAKE_ACTOR_ID: fixture.config.actorId,
      INTAKE_TARGET_ID: fixture.config.targetId,
      INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
      INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
    }
  }

  async function startApi(
    own: Own,
    fixture: Fixture,
    env: Record<string, string | undefined>,
    enabled: boolean,
  ) {
    const origin = `http://127.0.0.1:${await freePort()}`
    const child = startChild(
      own,
      'src/main.ts',
      {
        ...scope(fixture),
        INTAKE_DATABASE_URL: fixture.api.url,
        INTAKE_ORIGIN: origin,
        INTAKE_CREDENTIAL_REF: 'owned_drain_fixture',
        INTAKE_DEV_API_KEY: 'owned-fake-token',
        ...env,
      },
      enabled,
    )
    return { ...child, origin }
  }

  function startWorker(
    own: Own,
    fixture: Fixture,
    root: string,
    port: number,
    env: Record<string, string | undefined>,
    enabled: boolean,
  ) {
    return startChild(
      own,
      'src/agents/session/session-worker-main.ts',
      {
        ...scope(fixture),
        HOME: root,
        USER: process.env.USER,
        INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
        INTAKE_VM_PORT: String(port),
        INTAKE_AGENT_PROTECTED_ORIGINS: 'http://127.0.0.1:1',
        INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
        INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
        INTAKE_AGENT_STATE_ROOT: join(root, 'state'),
        INTAKE_CLAUDE_EXECUTABLE: '/host-provider-must-never-run',
        INTAKE_CODEX_EXECUTABLE: '/host-provider-must-never-run',
        ...env,
      },
      enabled,
    )
  }

  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string) {
    const deadline = Date.now() + 90_000
    let value = await read()
    while (!done(value) && Date.now() < deadline) {
      await delay(250)
      value = await read()
    }
    assert.ok(done(value), `${label}: ${JSON.stringify(value)}`)
    return value
  }

  /** Fails with the child's output when `promise` doesn't settle in time. */
  async function within<T>(
    promise: Promise<T>,
    label: string,
    child: Child,
    ms = 60_000,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}\n${child.output()}`)), ms)
    })
    try {
      return await Promise.race([promise, late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** A paired guest connection, retried until the worker's bridge listens. */
  async function guestPeer(t: TestHooks, root: string, port: number) {
    const deadline = Date.now() + 60_000
    for (;;) {
      try {
        return await offerGuest(t, { port, root }, 'claude', 'tools', TOOL_GUEST_GREETING)
      } catch (error) {
        if (Date.now() > deadline) {
          throw error
        }
        await delay(200)
      }
    }
  }

  /** A `/3` actor with a provider on, a pairing root for its worker and two batches. */
  async function vm3World(t: TestHooks) {
    // Short, as `stale-slots.functional.test.ts` keeps it: the pairing socket path sits in it.
    const root = await mkdtemp('/tmp/vm-drain-')
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    await mkdir(join(root, 'state'), { mode: 0o700 })
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: '0',
        selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        session_concurrency: 1,
      }),
    )
    return { root, own, fixture, port: await freePort() }
  }

  async function fenceRows(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ set_by: string; completed: boolean }>(
      'SELECT set_by, completed_at IS NOT NULL AS completed FROM agent_vm_drain_fence',
    )
    return rows.rows
  }

  async function sessionOf(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ session_state: string; parked: string | null }>(
      `SELECT s.session_state, p.reason AS parked FROM agent_session s
     LEFT JOIN agent_session_parked p ON p.attempt_id=s.attempt_id WHERE s.attempt_id=$1`,
      [attemptId],
    )
    return rows.rows[0]
  }

  /**
   * The state a turn that settled with unread items leaves (`settle` in `runSessionTurn`,
   * `agents/session/session-runner.service.ts`, with `pending > 0` and no fence): queued with the turn
   * counted, so the resume sweep runs it. The PG drain tests reach it through a real turn.
   */
  function requeuedAfterTurn(fixture: Fixture, attemptId: string) {
    return fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      attemptId,
    ])
  }

  /** Everything a start could write about the drain or the actor's `/3` sessions. */
  async function drainState(fixture: Fixture) {
    const rows = await fixture.db.pool.query(
      `SELECT
       (SELECT json_agg(f) FROM agent_vm_drain_fence f) AS fence,
       (SELECT json_agg(p) FROM agent_session_parked p) AS parked,
       (SELECT json_agg(d) FROM agent_session_drain_turn d) AS withheld,
       (SELECT json_agg(l) FROM agent_slot l) AS slots,
       (SELECT json_agg(json_build_array(s.attempt_id, s.session_state, s.turn_count))
          FROM agent_session s) AS sessions`,
    )
    return rows.rows[0]
  }

  /** Whether the attempt's claim found the fence: it withheld that turn's inbox. */
  async function claimedUnderFence(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query(
      'SELECT 1 FROM agent_session_drain_turn WHERE attempt_id=$1',
      [attemptId],
    )
    return rows.rowCount === 1
  }

  /**
   * A workflow's status in DBOS's own table (`dbos.workflow_status`, which `DBOSClient.getWorkflow`
   * reads), read as the admin: the worker keeps every connection its scheduler role allows.
   */
  async function workflowStatus(fixture: Fixture, workflowId: string) {
    const rows = await fixture.db.pool.query<{ status: string }>(
      'SELECT status FROM dbos.workflow_status WHERE workflow_uuid=$1',
      [workflowId],
    )
    return rows.rows[0]?.status
  }

  /** Holds a batch's row, so a claim of one of its sessions waits at its batch lock. */
  async function holdBatch(own: Own, fixture: Fixture, batchId: string) {
    const holder = await fixture.db.pool.connect()
    holder.on('error', () => {})
    let open = true
    // Destroying the connection ends its transaction without a round trip that could hang.
    const release = async () => {
      if (open) {
        open = false
        holder.release(true)
      }
    }
    own(release)
    // Held for as long as the test needs: the pool's idle-in-transaction limit would end it at 10 s.
    await holder.query('SET idle_in_transaction_session_timeout = 0')
    await holder.query('BEGIN')
    await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [batchId])
    const pid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid
    return { pid, release }
  }

  /** How many backends wait on `pid`'s locks. */
  async function waitingOn(fixture: Fixture, pid: number) {
    const rows = await fixture.db.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
      [pid],
    )
    return Number(rows.rows[0].count)
  }

  function webReady(child: Child) {
    return child.output().includes('"web_ready"')
  }

  test(
    'a build without drain support refuses a drain start in both children and writes no fence',
    { timeout: 120_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const env = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3', INTAKE_VM_AGENT_DRAIN: 'true' }
      const api = await startApi(own, fixture, env, false)
      const worker = startWorker(own, fixture, root, port, env, false)
      const [[apiCode], [workerCode]] = await Promise.all([api.exited, worker.exited])
      assert.strictEqual(apiCode, 1, api.output())
      assert.match(api.output(), /"code":"vm_agent_drain_disabled"/)
      assert.strictEqual(webReady(api), false)
      assert.strictEqual(workerCode, 1, worker.output())
      assert.match(worker.output(), /"code":"vm_agent_drain_disabled"/)
      assert.deepEqual(await fenceRows(fixture), [])
      // The same children start as today with the setting off.
      const control = await startApi(
        own,
        fixture,
        { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3' },
        false,
      )
      await until(async () => webReady(control), Boolean, 'control web_ready')
      await control.stop()
      assert.deepEqual(await fenceRows(fixture), [])
    },
  )

  test(
    'a build without drain support refuses to start either child on an actor whose fence is set, and writes nothing',
    { timeout: 120_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const queued = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      // Left by a drain started on a switch-on build, then rolled back to this one.
      await fixture.db.pool.query(
        "INSERT INTO agent_vm_drain_fence(actor_id,set_by) VALUES($1,'api')",
        [fixture.config.actorId],
      )
      const before = await drainState(fixture)
      // Local state each child would open: the secrets directory (claiming it writes a lock) and
      // the blob root (initializing it binds the store), both empty, and an agent state root that
      // doesn't exist yet.
      const secrets = join(root, 'secrets')
      // The store refuses a root reached through a symlink, as the temporary directory may be.
      const blobs = join(await realpath(root), 'blobs')
      await mkdir(secrets, { mode: 0o700 })
      await mkdir(blobs, { mode: 0o700 })
      const secretsBefore = await stat(secrets)
      const blobsBefore = await stat(blobs)
      const state = join(root, 'refused-state')
      const off = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3' }
      const api = await startApi(
        own,
        fixture,
        { ...off, INTAKE_SECRETS_DIR: secrets, INTAKE_BLOB_ROOT: blobs },
        false,
      )
      const worker = startWorker(
        own,
        fixture,
        root,
        port,
        { ...off, INTAKE_AGENT_STATE_ROOT: state },
        false,
      )
      const [[apiCode], [workerCode]] = await Promise.all([api.exited, worker.exited])
      assert.strictEqual(apiCode, 1, api.output())
      assert.match(api.output(), /"code":"vm_agent_drain_fence_unsupported"/)
      assert.strictEqual(webReady(api), false)
      assert.strictEqual(workerCode, 1, worker.output())
      assert.match(worker.output(), /"code":"vm_agent_drain_fence_unsupported"/)
      assert.deepEqual(await drainState(fixture), before)
      assert.strictEqual((await sessionOf(fixture, queued.attempt)).session_state, 'queued')
      assert.deepEqual(await readdir(secrets), [])
      assert.strictEqual((await stat(secrets)).mtimeMs, secretsBefore.mtimeMs)
      assert.deepEqual(await readdir(blobs), [])
      assert.strictEqual((await stat(blobs)).mtimeMs, blobsBefore.mtimeMs)
      assert.strictEqual(existsSync(state), false)
    },
  )

  test(
    'the recover-only check sets no fence with the drain setting on, and a build without drain support still refuses a fenced actor',
    { timeout: 120_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const queued = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      const recover = {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3',
        INTAKE_AGENT_RECOVER_ONLY: '1',
      }

      // A switch-on build given the drain setting only checks held capacity.
      const checker = startWorker(
        own,
        fixture,
        root,
        port,
        { ...recover, INTAKE_VM_AGENT_DRAIN: 'true' },
        true,
      )
      const [checkerCode] = await checker.exited
      assert.strictEqual(checkerCode, 0, checker.output())
      assert.match(checker.output(), /"event":"held_capacity_checked","released":0/)
      assert.deepEqual(await fenceRows(fixture), [])

      // A fence left by a drain launch: a build without drain support refuses and changes nothing.
      await fixture.db.pool.query(
        "INSERT INTO agent_vm_drain_fence(actor_id,set_by) VALUES($1,'api')",
        [fixture.config.actorId],
      )
      const before = await drainState(fixture)
      const refused = startWorker(own, fixture, root, port, recover, false)
      const [refusedCode] = await refused.exited
      assert.strictEqual(refusedCode, 1, refused.output())
      assert.match(refused.output(), /"code":"vm_agent_drain_fence_unsupported"/)
      assert.deepEqual(await drainState(fixture), before)
      assert.strictEqual((await sessionOf(fixture, queued.attempt)).session_state, 'queued')
    },
  )

  test(
    'a drain launch fences the actor and drains a retained /3 turn; restarted with the setting off it keeps the fence',
    { timeout: 300_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const pausedBatch = await fixture.seedCapture()

      // Before the drain: a Start on a paused batch, whose command workflow a `/3` worker runs to
      // its end, leaving the attempt queued with nothing left to wake it.
      await setBatchPause(fixture.api.pool, fixture.config, pausedBatch.batch.id, true)
      const started = (await startProcessing(
        fixture.api.pool,
        fixture.config,
        pausedBatch.batch.id,
        randomUUID(),
        {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: pausedBatch.batch.revision,
          subject_ids: [pausedBatch.packetA.id],
          stages: ['research'],
        },
      )) as { attempt_ids: string[] }
      const stranded = { attempt: started.attempt_ids[0] }
      const vm3 = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3' }
      const before = startWorker(own, fixture, root, port, vm3, true)
      // DBOS creates its system tables as the worker launches.
      await until(
        async () => before.output(),
        (text) => text.includes('session supervisor ready'),
        'first worker ready',
      )
      await until(
        async () => workflowStatus(fixture, `processing:${stranded.attempt}`),
        (status) => status === 'SUCCESS',
        'paused command workflow ended',
      )
      await before.stop()
      assert.strictEqual((await sessionOf(fixture, stranded.attempt)).session_state, 'queued')
      assert.strictEqual((await sessionOf(fixture, stranded.attempt)).parked, null)

      const retained = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      // Requeued after an earlier turn, so the resume sweep, not a command workflow, runs it.
      await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
        retained.attempt,
      ])
      const drain = {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3',
        INTAKE_VM_AGENT_DRAIN: 'true',
      }

      // The API starts first, as `pnpm dev` starts it, and sets the fence before it listens.
      const api = await startApi(own, fixture, drain, true)
      await until(async () => webReady(api), Boolean, 'drain API web_ready')
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'api', completed: false }])

      const worker = startWorker(own, fixture, root, port, drain, true)
      const offered = await guestPeer(t, root, port)
      const { frames: guest } = await within(offered.greeted, 'guest started', worker)
      // The retained turn runs: the drain finishes it.
      const command = await within(guest.read(), 'retained turn sent', worker)
      assert.strictEqual(command.attemptId, retained.attempt)
      await submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        lineageId: retained.job,
        actorId: fixture.identity.actor,
        idempotencyKey: randomUUID(),
        kind: 'chat',
        payload: { text: 'Sent while the turn runs.' },
      })
      await guest.send({ provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' } })
      await within(guest.read(), 'provider acknowledged', worker)
      await guest.send({ done: true })
      await until(
        async () => (await sessionOf(fixture, retained.attempt)).session_state,
        (state) => state === 'finished',
        'retained turn settled',
      )
      await until(
        async () => (await sessionOf(fixture, stranded.attempt)).parked,
        (reason) => reason === 'paused',
        'stranded attempt parked',
      )
      await until(
        async () => worker.output(),
        (text) => text.includes('"vm_agent_drain_complete"'),
        'drain complete reported',
      )
      const pending = await transaction(fixture.db.pool, (client) =>
        pendingSessionInbox(client, retained.job),
      )
      assert.strictEqual(pending, 1)
      const pause = await fixture.db.pool.query(
        'SELECT 1 FROM agent_batch_pause WHERE batch_id=$1',
        [pausedBatch.batch.id],
      )
      assert.strictEqual(pause.rowCount, 1)
      await worker.stop()
      await api.stop()

      // Restarted with the setting off before the switch: still `/3`, the fence stays, and the
      // pending chat queues no `/3` turn.
      const off = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3', INTAKE_VM_AGENT_DRAIN: 'false' }
      const restarted = startWorker(own, fixture, root, port, off, true)
      await until(
        async () => restarted.output(),
        (text) => text.includes('session supervisor ready'),
        'restarted worker ready',
      )
      // Several supervisor passes.
      await delay(3_000)
      assert.strictEqual((await sessionOf(fixture, retained.attempt)).session_state, 'finished')
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'api', completed: false }])
      await restarted.stop()
    },
  )

  test(
    'a drain worker started first fences an unfenced actor before its first claim; stopped with work retained, restarted with the setting off it drains that work',
    { timeout: 420_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const other = await fixture.seedCapture()
      // Both queued before the drain, each requeued after an earlier turn, so the resume sweep
      // runs them.
      const first = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      await requeuedAfterTurn(fixture, first.attempt)
      const retained = await lotSession(fixture, other, other.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      await requeuedAfterTurn(fixture, retained.attempt)
      assert.deepEqual(await fenceRows(fixture), [])
      // The barrier: the second claim waits at its batch's lock until the worker has stopped.
      const barrier = await holdBatch(own, fixture, other.batch.id)
      const drain = {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3',
        INTAKE_VM_AGENT_DRAIN: 'true',
      }

      const worker = startWorker(own, fixture, root, port, drain, true)
      const offered = await guestPeer(t, root, port)
      const { frames: guest } = await within(offered.greeted, 'guest started', worker)
      const command = await within(guest.read(), 'first turn sent', worker)
      assert.strictEqual(command.attemptId, first.attempt)
      // The worker wrote the fence, and before it claimed: the claim found it and withheld the inbox.
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'worker', completed: false }])
      assert.strictEqual(await claimedUnderFence(fixture, first.attempt), true)
      await guest.send({ provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' } })
      await within(guest.read(), 'provider acknowledged', worker)
      await guest.send({ done: true })
      await until(
        async () => (await sessionOf(fixture, first.attempt)).session_state,
        (state) => state === 'finished',
        'first turn settled',
      )
      await until(
        async () => waitingOn(fixture, barrier.pid),
        (count) => count > 0,
        'claim waits',
      )

      // Stopped mid-drain: the second attempt is still queued, unparked, and the drain incomplete.
      await worker.stop()
      await barrier.release()
      assert.notMatch(worker.output(), /"vm_agent_drain_complete"/)
      assert.deepEqual(await sessionOf(fixture, retained.attempt), {
        session_state: 'queued',
        parked: null,
      })
      assert.strictEqual(await claimedUnderFence(fixture, retained.attempt), false)
      await expect(
        requireDrainComplete(fixture.db.pool, fixture.config.actorId),
      ).rejects.toMatchObject({
        message: 'vm_agent_drain_incomplete',
      })

      // Restarted with the setting off: the fence still drains, and that same attempt runs.
      const off = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3', INTAKE_VM_AGENT_DRAIN: 'false' }
      const restarted = startWorker(own, fixture, root, port, off, true)
      const next = await guestPeer(t, root, port)
      // The stopped worker left that attempt's resume workflow pending, which the sweep counts as
      // live until its one-minute wake bucket has moved on twice (`wakePendingSessions`).
      const { frames: again } = await within(
        next.greeted,
        'retained guest started',
        restarted,
        180_000,
      )
      const resent = await within(again.read(), 'retained turn sent', restarted, 180_000)
      assert.strictEqual(resent.attemptId, retained.attempt)
      assert.strictEqual(await claimedUnderFence(fixture, retained.attempt), true)
      await submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        lineageId: first.job,
        actorId: fixture.identity.actor,
        idempotencyKey: randomUUID(),
        kind: 'chat',
        payload: { text: 'Sent to the finished session under the fence.' },
      })
      await again.send({
        provider: { providerSessionId: 'fixture-session-2', actualModel: 'haiku' },
      })
      await within(again.read(), 'retained provider acknowledged', restarted)
      await again.send({ done: true })
      await until(
        async () => (await sessionOf(fixture, retained.attempt)).session_state,
        (state) => state === 'finished',
        'retained turn settled',
      )
      // Several supervisor passes: the chat queued no turn, and the fence is the worker's still.
      await delay(3_000)
      assert.strictEqual((await sessionOf(fixture, first.attempt)).session_state, 'finished')
      const pending = await transaction(fixture.db.pool, (client) =>
        pendingSessionInbox(client, first.job),
      )
      assert.strictEqual(pending, 1)
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'worker', completed: false }])
      await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
      await restarted.stop()
    },
  )

  test(
    'the switched API refuses before web_ready while /3 work is retained, and starts once it is done',
    { timeout: 180_000 },
    async (t) => {
      const { own, fixture } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const retained = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      const switched = {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
      }
      // No fence was ever set: the retained work alone refuses the start.
      const refused = await startApi(own, fixture, switched, true)
      const [code] = await refused.exited
      assert.strictEqual(code, 1, refused.output())
      assert.match(refused.output(), /"code":"vm_agent_drain_incomplete"/)
      assert.strictEqual(webReady(refused), false)
      await expect(fetch(`${refused.origin}/api/v1/health`)).rejects.toThrow()

      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='finished', turn_count=1 WHERE attempt_id=$1",
        [retained.attempt],
      )
      const admitted = await startApi(own, fixture, switched, true)
      await until(async () => webReady(admitted), Boolean, 'switched API web_ready')
      assert.strictEqual((await fenceRows(fixture)).length, 1)
      await admitted.stop()
    },
  )

  test(
    'both switched children refuse while a set fence’s drain is incomplete; once it completes the worker stamps the fence',
    { timeout: 240_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const retained = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      await fixture.db.pool.query(
        "INSERT INTO agent_vm_drain_fence(actor_id,set_by) VALUES($1,'worker')",
        [fixture.config.actorId],
      )
      const switched = {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
      }
      const refusedApi = await startApi(own, fixture, switched, true)
      const [apiCode] = await within(refusedApi.exited, 'switched API refused', refusedApi)
      assert.strictEqual(apiCode, 1, refusedApi.output())
      assert.match(refusedApi.output(), /"code":"vm_agent_drain_incomplete"/)
      assert.strictEqual(webReady(refusedApi), false)
      const refused = startWorker(own, fixture, root, port, switched, true)
      const [code] = await within(refused.exited, 'switched worker refused', refused)
      assert.strictEqual(code, 1, refused.output())
      assert.match(refused.output(), /"code":"vm_agent_drain_incomplete"/)
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'worker', completed: false }])
      // It claimed nothing: the retained attempt is still queued for a `/3` worker.
      assert.strictEqual((await sessionOf(fixture, retained.attempt)).session_state, 'queued')

      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='finished', turn_count=1 WHERE attempt_id=$1",
        [retained.attempt],
      )
      const admitted = startWorker(own, fixture, root, port, switched, true)
      await until(
        async () => admitted.output(),
        (text) => text.includes('session supervisor ready'),
        'switched worker ready',
      )
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'worker', completed: true }])
      const admittedApi = await startApi(own, fixture, switched, true)
      await until(async () => webReady(admittedApi), Boolean, 'switched API web_ready')
      await admittedApi.stop()
      await admitted.stop()
    },
  )

  /**
   * A `/1` turn from a launch with VM tools off, run by the real runner and cancelled with its VM
   * reap unconfirmed: no `/3` work is left, but the actor's slot stays held.
   */
  async function cancelledUnreapedVm1Turn(fixture: Fixture, capture: Capture, root: string) {
    const vm1 = { ...VM3_PROFILE, id: 'shared-vm-agent/1' as const }
    const earlier = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: vm1,
    })
    const tools = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    const cancelledUnreaped: SessionDriver = async (turn, context) => {
      await turn.onStarted({ providerSessionId: 'vm1-conversation', actualModel: 'haiku' })
      await context.recordChild!({ kind: 'vm', command: JSON.stringify({ turn: 'cancelled' }) })
      const job = await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM processing_job WHERE id=$1',
        [earlier.job],
      )
      await cancelProcessing(
        fixture.api.pool,
        fixture.config,
        capture.batch.id,
        earlier.job,
        randomUUID(),
        {
          expected_revision: job.rows[0].revision,
          attempt_id: context.identity.attemptId,
        },
      )
      throw new ResearchReapPendingError()
    }
    try {
      await expect(
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: { ...fixture.config, profileId: vm1.id },
            host: {
              codexExecutable: 'unused',
              claudeExecutable: 'unused',
              stateRoot: join(root, 'state'),
              env: {},
            },
            toolUrl: tools.url,
            drivers: { [vm1.id]: cancelledUnreaped },
          },
          earlier.attempt,
          AbortSignal.timeout(60_000),
        ),
      ).rejects.toThrow(ResearchReapPendingError)
    } finally {
      await tools.close()
    }
  }

  const SWITCHED = {
    INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
  }

  /**
   * Both switched children, started on an unfenced actor with retained work: each refuses before
   * readiness. A held slot stops the worker at its own capacity check, before admission.
   */
  async function switchedStartsRefuse(
    own: Own,
    fixture: Fixture,
    root: string,
    port: number,
    refusal = 'vm_agent_drain_incomplete',
  ) {
    const api = await startApi(own, fixture, SWITCHED, true)
    const [apiCode] = await within(api.exited, 'switched API refused', api)
    assert.strictEqual(apiCode, 1, api.output())
    assert.match(api.output(), /"code":"vm_agent_drain_incomplete"/)
    assert.strictEqual(webReady(api), false)
    await expect(fetch(`${api.origin}/api/v1/health`)).rejects.toThrow()
    const worker = startWorker(own, fixture, root, port, SWITCHED, true)
    const [workerCode] = await within(worker.exited, 'switched worker refused', worker)
    assert.strictEqual(workerCode, 1, worker.output())
    assert.ok(worker.output().includes(`"code":"${refusal}"`), worker.output())
    assert.notMatch(worker.output(), /session supervisor ready/)
    // Neither set or stamped a fence.
    assert.deepEqual(await fenceRows(fixture), [])
  }

  /** Both switched children admit once earlier work and capacity have drained. */
  async function switchedStartsAdmit(own: Own, fixture: Fixture, root: string, port: number) {
    const api = await startApi(own, fixture, SWITCHED, true)
    await until(async () => webReady(api), Boolean, 'switched API web_ready')
    const worker = startWorker(own, fixture, root, port, SWITCHED, true)
    await until(
      async () => worker.output(),
      (text) => text.includes('session supervisor ready'),
      'switched worker ready',
    )
    await worker.stop()
    await api.stop()
  }

  test(
    'with no fence ever set, both switched children refuse before readiness while a queued /3 attempt is retained, and start once a /3 worker has run it',
    { timeout: 300_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      const retained = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      await requeuedAfterTurn(fixture, retained.attempt)

      await switchedStartsRefuse(own, fixture, root, port)
      assert.strictEqual((await sessionOf(fixture, retained.attempt)).session_state, 'queued')

      // An ordinary `/3` worker, with the drain setting off, runs the retained turn.
      const vm3 = startWorker(
        own,
        fixture,
        root,
        port,
        { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3' },
        true,
      )
      const offered = await guestPeer(t, root, port)
      const { frames: guest } = await within(offered.greeted, 'guest started', vm3)
      const command = await within(guest.read(), 'retained turn sent', vm3)
      assert.strictEqual(command.attemptId, retained.attempt)
      await guest.send({ provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' } })
      await within(guest.read(), 'provider acknowledged', vm3)
      await guest.send({ done: true })
      await until(
        async () => (await sessionOf(fixture, retained.attempt)).session_state,
        (state) => state === 'finished',
        'retained turn settled',
      )
      await vm3.stop()

      await switchedStartsAdmit(own, fixture, root, port)
      assert.deepEqual(await fenceRows(fixture), [{ set_by: 'api', completed: true }])
    },
  )

  test(
    'with no fence ever set, both switched children refuse before readiness while only a held slot is retained, and start once its reap is confirmed',
    { timeout: 240_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      const capture = await fixture.seedCapture()
      await cancelledUnreapedVm1Turn(fixture, capture, root)
      assert.deepEqual(await retainedVmWork(fixture.db.pool, fixture.config.actorId), {
        running: 0,
        queued: 0,
        heldSlots: 1,
        heldLanes: 0,
      })

      await switchedStartsRefuse(own, fixture, root, port, 'agent_reap_confirmation_required')

      // The worker's reap check, with the guest confirming the VM turn gone, frees the slot.
      const lock = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
      try {
        await recoverHeldCapacity(lock.owner, fixture.config, {
          confirmVmReaped: async () => true,
        })
      } finally {
        lock.owner.release(true)
      }
      await requireDrainComplete(fixture.db.pool, fixture.config.actorId)

      await switchedStartsAdmit(own, fixture, root, port)
      assert.deepEqual(await fenceRows(fixture), [])
    },
  )

  test(
    'on a genuinely fresh actor with no /3 work, both switched children start as today',
    { timeout: 120_000 },
    async (t) => {
      const { root, own, fixture, port } = await vm3World(t)
      await switchedStartsAdmit(own, fixture, root, port)
      assert.deepEqual(await fenceRows(fixture), [])
    },
  )
})
