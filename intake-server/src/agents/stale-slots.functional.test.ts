import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { laneOffer, offerGuest, rawGuest, realGuest } from '#test/support/vm-lanes.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { triggeredLeads } from '#test/support/sessions.ts'
import { formedLotBatch } from '#test/support/lot-sessions.ts'
import { transaction } from '#/db/database.ts'
import { ownedResources, type Own } from '@invimport/test-kit/owned'
import { freePort } from '@invimport/test-kit/io'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'

useSystemClock()

describe('stale-slots', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const FAST_CLOCK_PRELOAD = resolve(
    import.meta.dirname,
    '../../tests/support/workers/fast-clock-preload.ts',
  )
  /**
   * Monotonic speedup (`scaleWall: false`). At most 3, so each 45 s budget that a guest exchange
   * must beat (connection wait, removal proof) still leaves 15 s of real time.
   */
  const FAST_CLOCK_SPEED = 3
  /**
   * Monotonic milliseconds for the no-receipt probe only. At `FAST_CLOCK_SPEED` this is about
   * 2 s of real time. Unset, the worker keeps `STARTUP_REAP_CHECK_MS`.
   */
  const NO_RECEIPT_REAP_CHECK_MS = 6_000
  /** Slower, so the late-proof window leaves 5 s of real time above the 15 s it takes at 2x. */
  const LATE_PROOF_SPEED = 2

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

  /** A worker process for `shared-vm-agent/4` with its bridge on `port`. */
  function startWorker(
    own: Own,
    fixture: Fixture,
    root: string,
    port: number,
    extra: Record<string, string> = {},
    fastClockSpeed?: number,
  ) {
    const args = fastClockSpeed
      ? [
          '--import',
          'tsx',
          '--import',
          FAST_CLOCK_PRELOAD,
          'src/agents/session/session-worker-main.ts',
        ]
      : ['--import', 'tsx', 'src/agents/session/session-worker-main.ts']
    const worker = spawn(process.execPath, args, {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        USER: process.env.USER,
        INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
        INTAKE_VM_PORT: String(port),
        INTAKE_AGENT_PROTECTED_ORIGINS: 'http://127.0.0.1:1',
        INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
        INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
        INTAKE_AGENT_STATE_ROOT: join(root, 'state'),
        INTAKE_ACTOR_ID: fixture.config.actorId,
        INTAKE_TARGET_ID: fixture.config.targetId,
        INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
        INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret!,
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
        INTAKE_CLAUDE_EXECUTABLE: '/host-provider-must-never-run',
        INTAKE_CODEX_EXECUTABLE: '/host-provider-must-never-run',
        ...(fastClockSpeed ? { INTAKE_TEST_FAST_CLOCK_SPEED: String(fastClockSpeed) } : {}),
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    worker.stdout.on('data', (bytes: Buffer) => (output += bytes.toString()))
    worker.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
    const exited = once(worker, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
    own(async () => {
      if (worker.exitCode === null && worker.signalCode === null) {
        worker.kill('SIGKILL')
        await exited
      }
    })
    return { worker, exited, output: () => output }
  }

  /** Offer a lane as soon as the worker starts listening. The guest can delay its greeting. */
  async function whenListening<T>(offer: () => Promise<T>) {
    const deadline = Date.now() + 60_000
    for (;;) {
      try {
        return await offer()
      } catch (error) {
        if (Date.now() > deadline) throw error
        await delay(200)
      }
    }
  }

  function workerLane(t: TestHooks, root: string, port: number) {
    return whenListening(() => laneOffer(t, { port, root }, 'claude', 'tools'))
  }

  function offeredPeer(t: TestHooks, root: string, port: number) {
    return whenListening(() =>
      offerGuest(t, { port, root }, 'claude', 'tools', TOOL_GUEST_GREETING),
    )
  }

  /** A paired guest that has greeted, once a turn or probe of the worker starts it. */
  async function guestPeer(t: TestHooks, root: string, port: number) {
    return (await offeredPeer(t, root, port)).greeted
  }

  /**
   * The probe names the turn's command in the same bytes the turn sent, as the guest digests both
   * (`commandDigest` over `JSON.stringify`), and asks for the removal proof. `offered` is what
   * the probe adds for a guest that offered it.
   */
  function assertSameCommand(
    probe: Record<string, unknown>,
    command: Record<string, unknown>,
    offered: string[] = [],
  ) {
    assert.deepEqual(Object.keys(probe), ['inspectTerminal', 'requireReap', ...offered])
    assert.strictEqual(probe.requireReap, true)
    assert.strictEqual(JSON.stringify(probe.inspectTerminal), JSON.stringify(command))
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

  async function heldSlot(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{
      attempt_id: string
      turn_child: string | null
      vm_command: string | null
    }>('SELECT attempt_id,turn_child,vm_command FROM agent_slot WHERE attempt_id IS NOT NULL')
    return rows.rows
  }

  async function session(fixture: Fixture, attemptId?: string) {
    const rows = attemptId
      ? await fixture.db.pool.query<{ attempt_id: string; session_state: string }>(
          'SELECT attempt_id,session_state FROM agent_session WHERE attempt_id=$1',
          [attemptId],
        )
      : await fixture.db.pool.query<{ attempt_id: string; session_state: string }>(
          'SELECT attempt_id,session_state FROM agent_session',
        )
    return rows.rows[0]
  }

  async function failureCodes(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ code: string }>(
      "SELECT diagnostic->>'code' AS code FROM agent_session_failure WHERE attempt_id=$1 ORDER BY created_at",
      [attemptId],
    )
    return rows.rows.map((row) => row.code)
  }

  async function capabilityHeld(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query(
      'SELECT 1 FROM agent_session WHERE attempt_id=$1 AND capability_sha256 IS NOT NULL',
      [attemptId],
    )
    return rows.rowCount === 1
  }

  /**
   * A fixture with one `/4` Claude subscription turn dispatched to a paired fake guest: its batch's
   * Examine lead, or with `sibling`, the first of two lots' Research sessions of one formed batch.
   * The other lot's session stays queued behind the one slot the settings allow.
   */
  async function startVmTurn(
    t: TestHooks,
    fastClockSpeed?: number,
    extra: Record<string, string> = {},
    sibling = false,
  ) {
    // Short: the pairing directory sits in it.
    const root = await mkdtemp('/tmp/stale-slots-')
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    await mkdir(join(root, 'state'), { mode: 0o700 })
    // Before the fixture, so the workers stop before it is released.
    const own = ownedResources(t)
    const selection = {
      provider: 'claude',
      authentication: 'subscription',
      model: 'haiku',
    } as const
    let fixture: Fixture
    let batchId: string
    let queue: () => Promise<{ attempt: string }[]>
    if (sibling) {
      const lots = await formedLotBatch(t, { count: 2, selection, sessionConcurrency: 1 })
      fixture = lots.fixture
      batchId = lots.formed.batchId
      queue = lots.startSessions
    } else {
      const fresh = await processingFixture({ profileId: 'shared-vm-agent/4' })
      fixture = fresh
      own(() => fresh.dispose())
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection,
          session_concurrency: 1,
          web: { public_pages: false, prefer_datasheets: false },
        }),
      )
      const capture = await fixture.seedCapture()
      batchId = capture.batch.id
      // The worker here has no writer connection, so the test makes the Examine trigger's sweep.
      queue = () => triggeredLeads(fresh, [capture.batch.id])
    }
    const port = await freePort()
    const first = startWorker(own, fixture, root, port, extra, fastClockSpeed)
    const offered = await workerLane(t, root, port)
    await until(
      async () => first.output(),
      (text) => text.includes('session supervisor ready'),
      'worker ready',
    )
    const queued = await queue()
    return {
      own,
      root,
      fixture,
      port,
      first,
      started: await offered.started,
      batchId,
      queued,
    }
  }

  async function runningVmTurn(
    t: TestHooks,
    fastClockSpeed?: number,
    extra: Record<string, string> = {},
    sibling = false,
  ) {
    const { own, root, fixture, port, first, started, queued } = await startVmTurn(
      t,
      fastClockSpeed,
      extra,
      sibling,
    )
    const frames = await rawGuest(started, TOOL_GUEST_GREETING)
    const command = await frames.read()
    await frames.send({
      provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
    })
    assert.strictEqual((await frames.read()).ok, true)
    const held = await heldSlot(fixture)
    assert.strictEqual(held.length, 1)
    assert.strictEqual(held[0].turn_child, 'vm')
    // The record is the exact command the guest received, so a later probe can name it.
    assert.strictEqual(held[0].vm_command, JSON.stringify(command))
    // The first queued session is the one the worker drives; any other is still queued.
    assert.strictEqual(held[0].attempt_id, queued[0].attempt)
    return {
      own,
      root,
      fixture,
      port,
      first,
      command,
      attemptId: held[0].attempt_id,
      sibling: queued[1]?.attempt,
    }
  }

  test(
    'a worker dies after committing the VM command but before send, and restart reaps only that run',
    { timeout: 180_000 },
    async (t) => {
      const { own, root, fixture, port, first, started, batchId } = await startVmTurn(t)
      // session-runner.ts takes FOR SHARE in sendGate after coordinator.ts records the child.
      // Hold its batch row before greeting, so the slot can commit but the command cannot leave.
      const gate = await fixture.db.pool.connect()
      const bytes: Buffer[] = []
      started.socket.on('data', (chunk: Buffer) => bytes.push(chunk))
      const closed = new Promise<void>((resolve) => started.socket.once('close', () => resolve()))
      try {
        await gate.query('BEGIN')
        await gate.query('SELECT id FROM public.capture_batch WHERE id=$1 FOR UPDATE', [batchId])
        await rawGuest(started, TOOL_GUEST_GREETING)
        await until(
          () => heldSlot(fixture),
          (rows) => Boolean(rows[0]?.vm_command),
          'committed command',
        )
        first.worker.kill('SIGKILL')
        assert.strictEqual((await first.exited)[1], 'SIGKILL')
        await closed
        assert.strictEqual(bytes.length, 0)
      } finally {
        await gate.query('ROLLBACK')
        gate.release()
      }
      const [slot] = await heldSlot(fixture)
      assert.ok(slot.vm_command)
      const command = JSON.parse(slot.vm_command)
      assert.strictEqual(command.credential.run_id, started.binding.run_id)
      const recordsDir = join(root, 'runs')
      const sessionsRoot = join(root, 'sessions')
      await mkdir(sessionsRoot, { recursive: true })
      await until(
        () => readdir(recordsDir),
        (files) => files.includes(started.binding.run_id + '.removed'),
        'keeper removal',
      )
      const next = startWorker(own, fixture, root, port)
      const probe = await (await workerLane(t, root, port)).started
      assert.strictEqual(probe.selector, 'probe')
      assert.strictEqual(probe.binding.version_id, null)
      const reads = vi.spyOn(Frames.prototype, 'read')
      let providerStarts = 0
      await realGuest({ root, recordsDir, sessionsRoot }, probe, async () => {
        providerStarts++
        throw new Error('unexpected provider start')
      })
      const packet = await reads.mock.results[0].value
      assert.ok(packet)
      // The real guest offers to say why it refuses.
      assertSameCommand(packet, command, ['turn_faults'])
      assert.strictEqual(providerStarts, 0)
      await until(
        async () => next.output(),
        (text) => text.includes('session supervisor ready'),
        'restarted worker ready',
      )
      assert.deepEqual(await heldSlot(fixture), [])
      assert.deepEqual(await session(fixture), {
        attempt_id: slot.attempt_id,
        session_state: 'interrupted',
      })
      assert.deepEqual(await failureCodes(fixture, slot.attempt_id), ['agent_worker_interrupted'])
      assert.strictEqual(await capabilityHeld(fixture, slot.attempt_id), false)
      next.worker.kill('SIGTERM')
      assert.strictEqual((await next.exited)[0], 0, next.output())
    },
  )

  test(
    'a stopping worker waits for its VM turn’s removal proof and releases the slot',
    { timeout: 240_000 },
    async (t) => {
      const { root, fixture, port, first, command, attemptId } = await runningVmTurn(t)
      first.worker.kill('SIGTERM')
      // The relay's next connection carries the removal check for the exact command.
      const prober = await guestPeer(t, root, port)
      assertSameCommand(await prober.frames.read(), command)
      // Longer than the scheduler's own 10 s shutdown wait.
      await delay(12_000)
      await prober.frames.send({ terminalOutcome: 'worker_removed' })
      const [code] = await first.exited
      assert.strictEqual(code, 0, first.output())
      assert.deepEqual(await heldSlot(fixture), [])
      assert.deepEqual(await session(fixture), {
        attempt_id: attemptId,
        session_state: 'interrupted',
      })
      assert.deepEqual(await failureCodes(fixture, attemptId), ['agent_worker_interrupted'])
      const capability = await fixture.db.pool.query(
        'SELECT 1 FROM agent_session WHERE attempt_id=$1 AND capability_sha256 IS NOT NULL',
        [attemptId],
      )
      assert.strictEqual(capability.rowCount, 0)
    },
  )

  test(
    'a slot shutdown could not confirm is released by the next start once the guest confirms it',
    { timeout: 300_000 },
    async (t) => {
      const { own, root, fixture, port, first, command, attemptId } = await runningVmTurn(
        t,
        LATE_PROOF_SPEED,
      )
      const killedAt = performance.now()
      first.worker.kill('SIGTERM')
      // The relay reconnects and gets the probe; the guest never answers before the 30 s bound
      // ends proof waits (`bridge.endProofWaits()`).
      const late = await guestPeer(t, root, port)
      assertSameCommand(await late.frames.read(), command)
      if (!late.socket.closed) {
        await once(late.socket, 'close')
      }
      // TODO(#996): a cutoff that slipped within the window would still pass.
      // In the worker's time: the 30 s bound closed the probe, not its own 45 s budget or teardown.
      // Measured from the kill, which comes before the bound starts, so load only adds time.
      const closedAfterMs = (performance.now() - killedAt) * LATE_PROOF_SPEED
      assert.ok(
        closedAfterMs >= 29_000 && closedAfterMs < 40_000,
        `closed after ${closedAfterMs} ms`,
      )
      const [code] = await first.exited
      assert.strictEqual(code, 0, first.output())
      const kept = await heldSlot(fixture)
      assert.strictEqual(kept.length, 1, first.output())
      assert.strictEqual(kept[0].attempt_id, attemptId)
      assert.strictEqual((await session(fixture)).session_state, 'running')

      // `pnpm agents:reap`'s mode: the check alone, through a guest that confirms the removal.
      const check = startWorker(own, fixture, root, port, { INTAKE_AGENT_RECOVER_ONLY: '1' })
      const prober = await guestPeer(t, root, port)
      assertSameCommand(await prober.frames.read(), command)
      await prober.frames.send({ terminalOutcome: 'worker_removed' })
      const [checked] = await check.exited
      assert.strictEqual(checked, 0, check.output())
      assert.match(
        check.output(),
        new RegExp(
          `"event":"held_capacity_released","holds":"slot","attempt_id":"${attemptId}","reason":"vm_worker_removed"`,
        ),
      )
      assert.match(check.output(), /"event":"held_capacity_checked","released":1/)
      assert.deepEqual(await heldSlot(fixture), [])
      // The check interrupts the session it released, in the release's transaction.
      assert.strictEqual((await session(fixture)).session_state, 'interrupted')

      const next = startWorker(own, fixture, root, port)
      await until(
        async () => next.output(),
        (text) => text.includes('session supervisor ready'),
        'next start ready',
      )
      assert.deepEqual(await session(fixture), {
        attempt_id: attemptId,
        session_state: 'interrupted',
      })
      // One diagnostic per turn: the stopped worker's unconfirmed reap if it got to record it,
      // otherwise the interruption the next start records.
      const codes = await failureCodes(fixture, attemptId)
      assert.strictEqual(codes.length, 1, JSON.stringify(codes))
      assert.ok(['agent_reap_pending', 'agent_worker_interrupted'].includes(codes[0]), codes[0])
      next.worker.kill('SIGTERM')
      assert.strictEqual((await next.exited)[0], 0, next.output())
    },
  )

  async function cancelAttempt(fixture: Fixture, attemptId: string) {
    const attempt = await fixture.db.pool.query<{ job_id: string; batch_id: string }>(
      'SELECT job_id, batch_id FROM processing_attempt WHERE id=$1',
      [attemptId],
    )
    const job = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [attempt.rows[0].job_id],
    )
    const cancelled = await fixture.http(
      `/batches/${attempt.rows[0].batch_id}/processing/${attempt.rows[0].job_id}/cancellation`,
      { expected_revision: job.rows[0].revision, attempt_id: attemptId },
    )
    assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
  }

  test(
    'a dropped removal probe is asked again and the turn releases its slot',
    { timeout: 120_000 },
    async (t) => {
      const { root, fixture, port, first, command, attemptId } = await runningVmTurn(
        t,
        FAST_CLOCK_SPEED,
      )
      await cancelAttempt(fixture, attemptId)
      const dropped = await guestPeer(t, root, port)
      assertSameCommand(await dropped.frames.read(), command)
      dropped.socket.destroy()
      const confirmed = await guestPeer(t, root, port)
      assertSameCommand(await confirmed.frames.read(), command)
      await confirmed.frames.send({ terminalOutcome: 'worker_removed' })
      await until(
        async () => heldSlot(fixture),
        (rows) => rows.length === 0,
        'slot released by the same turn',
      )
      const codes = await failureCodes(fixture, attemptId)
      // Cancellation wins the diagnostic. A missed reap would have kept the slot and recorded
      // agent_reap_pending instead of settling.
      assert.deepEqual(codes, ['agent_cancelled'], JSON.stringify(codes))
      assert.strictEqual((await session(fixture)).session_state, 'cancelled')
      assert.strictEqual(await capabilityHeld(fixture, attemptId), false)
      assert.strictEqual(first.worker.exitCode, null)
      first.worker.kill('SIGTERM')
      assert.strictEqual((await first.exited)[0], 0, first.output())
    },
  )

  test(
    'a running worker releases a slot once the guest confirms a reap it already missed',
    { timeout: 180_000 },
    async (t) => {
      const { root, fixture, port, first, command, attemptId } = await runningVmTurn(
        t,
        FAST_CLOCK_SPEED,
      )
      await cancelAttempt(fixture, attemptId)
      // No relay answers during the turn's own budget, so the turn keeps the slot.
      await until(
        async () => failureCodes(fixture, attemptId),
        (codes) => codes.includes('agent_reap_pending'),
        'reap left pending',
      )
      assert.strictEqual((await heldSlot(fixture)).length, 1)
      assert.strictEqual((await session(fixture)).session_state, 'running')
      const confirmed = await guestPeer(t, root, port)
      assertSameCommand(await confirmed.frames.read(), command)
      await confirmed.frames.send({ terminalOutcome: 'worker_removed' })
      await until(
        async () => heldSlot(fixture),
        (rows) => rows.length === 0,
        'slot released without a restart',
      )
      assert.strictEqual((await session(fixture)).session_state, 'cancelled')
      const codes = await failureCodes(fixture, attemptId)
      assert.deepEqual(codes, ['agent_reap_pending'], JSON.stringify(codes))
      assert.strictEqual(await capabilityHeld(fixture, attemptId), false)
      assert.match(first.output(), /"event":"held_capacity_released"/)
      assert.strictEqual(first.worker.exitCode, null)
      first.worker.kill('SIGTERM')
      assert.strictEqual((await first.exited)[0], 0, first.output())
    },
  )

  test(
    'a running worker keeps a slot when the guest has no removal receipt',
    { timeout: 180_000 },
    async (t) => {
      const { root, fixture, port, first, command, attemptId } = await runningVmTurn(
        t,
        FAST_CLOCK_SPEED,
        { INTAKE_TEST_REAP_CHECK_MS: String(NO_RECEIPT_REAP_CHECK_MS) },
      )
      await cancelAttempt(fixture, attemptId)
      await until(
        async () => failureCodes(fixture, attemptId),
        (codes) => codes.includes('agent_reap_pending'),
        'reap left pending',
      )
      const state = (await session(fixture)).session_state
      const asked = await guestPeer(t, root, port)
      assertSameCommand(await asked.frames.read(), command)
      // The receipt never arrives. The probe's own budget has to end with the slot still held.
      // TODO(#996): these reads can run before the recheck's release would commit.
      await until(
        async () => asked.socket.destroyed,
        (destroyed) => destroyed,
        'probe ended without a receipt',
      )
      assert.strictEqual((await heldSlot(fixture)).length, 1)
      assert.strictEqual((await session(fixture)).session_state, state)
      assert.strictEqual(await capabilityHeld(fixture, attemptId), true)
      assert.deepEqual(await failureCodes(fixture, attemptId), ['agent_reap_pending'])
      assert.strictEqual(first.worker.exitCode, null)
      first.worker.kill('SIGTERM')
      assert.strictEqual((await first.exited)[0], 0, first.output())
    },
  )

  test(
    'a running worker does not ask a turn it is still driving for a removal receipt',
    { timeout: 120_000 },
    async (t) => {
      const {
        root,
        fixture,
        port,
        first,
        command,
        attemptId,
        sibling: witnessAttempt,
      } = await runningVmTurn(t, FAST_CLOCK_SPEED, {}, true)
      assert.ok(witnessAttempt)
      // Seed a second eligible held VM slot (not driven by this worker) to witness a full recheck
      // pass, and offer two guest connections so an erroneous probe of the driving slot cannot be
      // hidden behind a single-peer timeout. The witness is the driving turn's sibling lot in the
      // same batch, so releasing it must leave its batch's running turn alone.
      const witness = { attempt: witnessAttempt }
      await transaction(fixture.db.pool, async (client) => {
        await client.query(
          "UPDATE processing_job SET state='running' WHERE current_attempt_id=$1",
          [witness.attempt],
        )
        await client.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
          witness.attempt,
        ])
        await client.query("UPDATE agent_session SET session_state='running' WHERE attempt_id=$1", [
          witness.attempt,
        ])
      })
      // TODO(#993): the witness command keeps the driving turn's lineage and manifest.
      const witnessCommand: Record<string, unknown> = {
        ...command,
        attemptId: witness.attempt,
        credential: {
          ...(command.credential as Record<string, unknown>),
          run_id: randomUUID(),
        },
      }
      const seededWitnessSlot = await fixture.db.pool.query(
        `UPDATE agent_slot
         SET attempt_id=$2,claimed_at=now(),turn=1,turn_child='vm',vm_command=$3
         WHERE actor_id=$1
           AND slot_index=(SELECT slot_index FROM agent_slot WHERE actor_id=$1 AND attempt_id IS NULL ORDER BY slot_index LIMIT 1)`,
        [fixture.config.actorId, witness.attempt, JSON.stringify(witnessCommand)],
      )
      assert.strictEqual(seededWitnessSlot.rowCount, 1)
      const peers = [await offeredPeer(t, root, port), await offeredPeer(t, root, port)]
      const receivedProbes: Record<string, unknown>[] = []
      const observePeer = async (peer: Awaited<ReturnType<typeof offeredPeer>>) => {
        try {
          const guest = await peer.greeted
          const probe = await guest.frames.read()
          receivedProbes.push(probe)
          await guest.frames.send({ terminalOutcome: 'worker_removed' }).catch(() => undefined)
        } catch {
          // The unused peer closes when the test tears down the recheck lanes below.
        }
      }
      const observers = peers.map(observePeer)
      await until(
        async () => heldSlot(fixture),
        (rows) => !rows.some((row) => row.attempt_id === witness.attempt),
        'witness slot released by recheck pass',
      )
      // Both peers stayed observed until the witness release committed: only the witness was probed.
      assert.strictEqual(receivedProbes.length, 1, JSON.stringify(receivedProbes))
      assertSameCommand(receivedProbes[0], witnessCommand)
      const held = await heldSlot(fixture)
      assert.strictEqual(held.length, 1, JSON.stringify(held))
      assert.strictEqual(held[0].attempt_id, attemptId)
      assert.strictEqual((await session(fixture, attemptId)).session_state, 'running')
      assert.strictEqual(await capabilityHeld(fixture, attemptId), true)
      assert.strictEqual(first.worker.exitCode, null)
      // Close the recheck lanes and stop. The shutdown probe's answer is covered on the system clock
      // by `a stopping worker waits for its VM turn’s removal proof`.
      for (const peer of peers) {
        peer.lane.destroy()
      }
      await Promise.all(observers)
      first.worker.kill('SIGTERM')
      assert.strictEqual((await first.exited)[0], 0, first.output())
    },
  )

  test(
    'a turn cancelled while its VM command is being recorded sends nothing and frees its slot',
    { timeout: 120_000 },
    async (t) => {
      const root = await mkdtemp('/tmp/stale-record-')
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      testCleanup(t).after(() => fixture.dispose())
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          web: { public_pages: false, prefer_datasheets: false },
        }),
      )
      const capture = await fixture.seedCapture()
      const [{ attempt }] = await triggeredLeads(fixture, [capture.batch.id])
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
        protectedHosts: [],
      })
      testCleanup(t).after(() => bridge.close())
      const offered = await offeredPeer(t, root, port)
      let received = false
      void offered.greeted
        .then((guest) => guest.frames.read())
        .then(
          () => {
            received = true
          },
          () => undefined,
        )
      const control = new AbortController()
      const turn = runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: {
            stateRoot: root,
            env: {},
            claudeExecutable: '/unused',
            codexExecutable: '/unused',
          },
          toolUrl: 'http://127.0.0.1:1',
          drivers: {
            'shared-vm-agent/4': (sessionTurn, context) =>
              bridge.driver(sessionTurn, {
                ...context,
                // The worker is stopped while the record is being written.
                recordChild: async (child) => {
                  await context.recordChild!(child)
                  control.abort()
                  await delay(200)
                },
              }),
          },
        },
        attempt,
        control.signal,
      )
      // Before the fix this waited 45 s for a proof of a command that was never sent.
      const started = Date.now()
      assert.strictEqual(await turn, 'interrupted')
      assert.ok(Date.now() - started < 30_000)
      await delay(500)
      assert.strictEqual(received, false)
      assert.deepEqual(await heldSlot(fixture), [])
    },
  )
})
