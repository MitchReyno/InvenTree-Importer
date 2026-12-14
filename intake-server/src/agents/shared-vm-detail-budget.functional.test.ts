// The rule for a failed turn's detail record: its I/O is optional and bounded on both sides, by
// what the host says it has left, so losing the detail never delays, drops or changes the outcome,
// the report or the trailer.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import crypto, { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import * as fs from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferred } from '@invimport/test-kit'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import {
  awaitRecordedEnd,
  commandDigest,
  DETAIL_ANSWER_RESERVE_MS,
  DETAIL_READ_BUDGET_MS,
  DETAIL_REPORT_RESERVE_MS,
  DETAIL_WRITE_BUDGET_MS,
  journalTurn,
  journalTurnEnd,
  type JournalFiles,
} from '#/agents/shared-vm/journal.ts'
import { journalEnvelope } from '#/agents/shared-vm/turn-end.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import type { TLSSocket } from 'node:tls'
import {
  bridgeFixture,
  coordinatorTurn,
  guestManifest,
  guestOptions,
  guestRoot,
  HOST_BUDGET,
  guestGreeting,
  HOST_CAPTURE,
  pairedGuestSocket,
  RUNNER_CUTOFF_RESERVE_MS,
} from '#test/support/vm-hops.ts'
import { detailClock, ioSettled } from '#test/support/detail-clock.ts'
import { frameLimitFailure } from '#test/support/frame-limit.ts'
import { testScope, type TestScope } from '#test/support/test-scope.ts'
import { before, describe } from 'node:test'

describe('shared-vm-detail-budget', () => {
  let produced: Awaited<ReturnType<typeof frameLimitFailure>>
  before(async () => {
    produced = await frameLimitFailure()
  })
  const finalFrame = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
  const withCause = { terminalOutcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }

  /** The provider runner of a turn whose CLI failed that way, leaving that record. */
  function failsWithRecord(before?: () => Promise<unknown>): typeof nativeTurn {
    return async (context) => {
      await before?.()
      context.rawOutput?.collect({ provider: 'claude', finalize: async () => produced.record })
      throw new NativeSessionError('agent_turn_failed', { cause: produced.cause })
    }
  }

  type WriteStep = 'create' | 'write' | 'sync' | 'close' | 'rename' | 'directory_sync'

  /**
   * The guest's journal I/O with a shared trace, holding one step of the record's publication
   * until `release`. With `holdEntryClose`, the entry's close waits until publication has opened
   * the record, or two seconds, so the trace shows which came first. The held step's gate and every
   * file operation belong to the test's `scope`, so teardown lets the step go and joins them.
   */
  function tracedFiles(scope: TestScope, held?: WriteStep, holdEntryClose = false) {
    const trace: string[] = []
    const gate = scope.gate()
    const track = <T>(work: Promise<T>) => scope.start(work)
    const reached = deferred()
    const recordOpened = deferred()
    const published = deferred()
    let entrySyncs = 0
    let renamed = false
    const hold = async (step: WriteStep) => {
      if (step === held) {
        trace.push('held:' + step)
        reached.resolve()
        await gate.held
      }
    }
    const files: JournalFiles = {
      ...fs,
      open: (file, flags, mode) => track(tracedOpen(file, flags, mode)),
      rename: (from, to) =>
        track(
          (async () => {
            await hold('rename')
            await fs.rename(from, to)
            renamed = true
            trace.push('renamed')
          })(),
        ),
    }
    async function tracedOpen(...[file, flags, mode]: Parameters<typeof fs.open>) {
      const name = String(file)
      const temporary = /\.detail\.tmp-[0-9a-f]+$/.test(name)
      const entry = flags === 'wx' && !name.includes('.detail')
      const directory = flags === 'r' && !name.includes('.detail') && renamed
      if (temporary) {
        trace.push('record_open')
        recordOpened.resolve()
        await hold('create')
      }
      const handle = await fs.open(file, flags, mode)
      return Object.assign(Object.create(handle), {
        writeFile: (data: string) =>
          track(
            (async () => {
              if (temporary) {
                await hold('write')
              }
              return handle.writeFile(data)
            })(),
          ),
        sync: () =>
          track(
            (async () => {
              if (temporary) {
                await hold('sync')
              }
              if (directory) {
                await hold('directory_sync')
              }
              await handle.sync()
              if (entry && ++entrySyncs === 2) {
                trace.push('outcome_synced')
              }
              if (directory) {
                trace.push('directory_synced')
                published.resolve()
              }
            })(),
          ),
        close: () =>
          track(
            (async () => {
              if (temporary) {
                await hold('close')
              }
              if (entry && holdEntryClose) {
                trace.push('entry_close')
                // A wrong order never opens the record; the fallback is cancelled once it does.
                let fallback: ReturnType<typeof setTimeout> | undefined
                await Promise.race([
                  recordOpened.promise,
                  new Promise((resolve) => (fallback = globalThis.setTimeout(resolve, 2000))),
                ])
                globalThis.clearTimeout(fallback)
              }
              await handle.close()
              if (entry) {
                trace.push('entry_closed')
              }
            })(),
          ),
      })
    }
    /** Lets the held step go and waits for publication to finish, before the test's cleanup. */
    const finish = async () => {
      gate.release()
      await published.promise
    }
    return { files, trace, release: gate.release, finish, reached: reached.promise }
  }

  /** Notes `final_frame` in `trace` when the guest writes its final frame to `socket`. */
  function traceFinalFrame<Socket extends TLSSocket>(socket: Socket, trace: string[]) {
    const write = socket.write.bind(socket) as (...args: unknown[]) => boolean
    socket.write = ((...args: unknown[]) => {
      if (!trace.includes('final_frame') && Buffer.from(args[0] as Buffer).includes('"failure"')) {
        trace.push('final_frame')
      }
      return write(...args)
    }) as typeof socket.write
    return socket
  }

  /** A fresh direct Claude turn's command. */
  function directTurn() {
    return {
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest: guestManifest('shared-vm-agent/1', 'claude'),
      text: 'Opening',
      instructions: 'Rules',
      tools: [],
    }
  }

  /**
   * A negotiated failed turn through the real plain guest, with its journal I/O replaced. With a
   * `cutoffMs` the turn captures and its trailer is read; with `null` it captures nothing.
   */
  async function guestTurn(
    scope: TestScope,
    files: JournalFiles,
    trace: string[],
    budget: Record<string, unknown> = HOST_BUDGET,
    cutoffMs: number | null = HOST_CAPTURE.cutoff_ms,
    beforeReport?: () => Promise<void>,
  ) {
    const root = await guestRoot(scope)
    const command = directTurn()
    const turn = await pairedGuestSocket(scope, root)
    const serving = serveGuestTurn(traceFinalFrame(turn.socket, trace), {
      ...guestOptions(scope, root),
      runNative: failsWithRecord(),
      journalFiles: files,
    })
    scope.start(serving)
    await turn.coordinator.frame()
    turn.coordinator.send({
      ...command,
      ...budget,
      ...(cutoffMs === null ? {} : { raw_output: { cutoff_ms: cutoffMs } }),
    })
    await beforeReport?.()
    const final = await turn.coordinator.frame()
    const trailer = cutoffMs === null ? undefined : await turn.coordinator.frame()
    const end = await turn.coordinator.end()
    const entry = join(root, 'sessions', command.lineage, command.attemptId + '-1')
    return { root, command, entry, final, trailer, end, serving }
  }

  for (const step of ['create', 'write', 'sync', 'close', 'rename', 'directory_sync'] as const) {
    test(`a record whose ${step} stalls waits its budget, then the report and trailer go out`, async (t) => {
      const scope = testScope(t)
      const clock = detailClock(t, scope, { trailerTimers: true })
      const { files, trace, finish, reached } = tracedFiles(scope, step)
      // Publication holds at the step; the guest reports only once the clock passes its deadline.
      const turn = await guestTurn(
        scope,
        files,
        trace,
        HOST_BUDGET,
        HOST_CAPTURE.cutoff_ms,
        async () => {
          await reached
          await clock.armed()
          clock.advance(DETAIL_WRITE_BUDGET_MS - 1)
          await ioSettled()
          assert.ok(!trace.includes('final_frame'), 'no report a millisecond before the deadline')
          clock.advance(1)
        },
      )
      assert.deepEqual(turn.final, finalFrame)
      assert.deepEqual(turn.trailer, { raw_output: produced.record })
      assert.deepEqual(turn.end, Buffer.alloc(0))
      assert.deepEqual(clock.delays, [DETAIL_WRITE_BUDGET_MS], 'one wait, for the whole budget')
      assert.deepEqual(
        clock.trailerTimers.map(({ origin }) => origin),
        ['guest take'],
      )
      assert.equal(
        await readFile(turn.entry, 'utf8'),
        commandDigest(turn.command) + '\nagent_turn_failed\n',
      )
      await turn.serving
      await finish()
    })
  }

  test('publication starts before the entry is closed, and a record in time precedes the report', async (t) => {
    const scope = testScope(t)
    // The detail wait can end only by publication finishing, and the rename is let through only
    // once the guest is waiting: no real file operation races a live timer.
    const clock = detailClock(t, scope, { trailerTimers: true })
    const { files, trace, finish } = tracedFiles(scope, 'rename', true)
    void clock.armed().then(finish)
    const turn = await guestTurn(scope, files, trace)
    await turn.serving
    assert.deepEqual(clock.delays, [DETAIL_WRITE_BUDGET_MS])
    // The required order only: the outcome is synced before publication starts, publication starts
    // before the entry's close, and a record published within the budget is on disk before the
    // report, so a teardown after the report keeps it. The entry's close and the rename are
    // independent once publication has started, so their order isn't asserted. `final_frame` is
    // noted when the guest writes it, so the directory sync must have finished before that write.
    const at = (event: string) => {
      assert.ok(trace.includes(event), event + ' in ' + trace.join(' '))
      return trace.indexOf(event)
    }
    assert.ok(at('outcome_synced') < at('record_open'), trace.join(' '))
    assert.ok(at('record_open') < at('entry_close'), trace.join(' '))
    assert.ok(at('directory_synced') < at('final_frame'), trace.join(' '))
    assert.deepEqual(turn.final, finalFrame)
    assert.deepEqual(turn.trailer, { raw_output: produced.record })
    assert.deepEqual(
      clock.trailerTimers.map(({ origin }) => origin),
      ['guest take'],
    )
    const probe = await pairedGuestSocket(scope, turn.root)
    const probing = serveGuestTurn(probe.socket, guestOptions(scope, turn.root))
    scope.start(probing)
    await probe.coordinator.frame()
    probe.coordinator.send({ inspectTerminal: turn.command, ...HOST_BUDGET })
    assert.deepEqual(await probe.coordinator.frame(), withCause)
    await probing
  })

  // Each packet is one a coordinator sends: an older one sends a cutoff and no deadline, and an
  // upgraded one sends the cutoff `RUNNER_CUTOFF_RESERVE_MS` before the deadline, or no cutoff for
  // a turn that doesn't capture.
  for (const [name, budget, cutoffMs] of [
    ['an older coordinator sends no deadline', {}, HOST_CAPTURE.cutoff_ms],
    ['the deadline is spent', { deadline_ms: DETAIL_REPORT_RESERVE_MS - 1 }, null],
    [
      'the capture cutoff is spent',
      { deadline_ms: DETAIL_REPORT_RESERVE_MS - 1 + RUNNER_CUTOFF_RESERVE_MS },
      DETAIL_REPORT_RESERVE_MS - 1,
    ],
  ] as const) {
    test(`a guest whose ${name} arms no wait and reports at once`, async (t) => {
      const scope = testScope(t)
      const clock = detailClock(t, scope, { trailerTimers: true })
      const { files, trace, finish, reached } = tracedFiles(scope, 'rename')
      const turn = await guestTurn(scope, files, trace, budget, cutoffMs)
      await reached
      assert.deepEqual(turn.final, finalFrame)
      assert.deepEqual(clock.delays, [])
      // A turn that captures still delivers its trailer; the trailer's own bounds are #629's.
      const captures = cutoffMs !== null
      assert.deepEqual(turn.trailer, captures ? { raw_output: produced.record } : undefined)
      assert.deepEqual(turn.end, Buffer.alloc(0))
      assert.deepEqual(
        clock.trailerTimers.map(({ origin }) => origin),
        captures ? ['guest take'] : [],
      )
      await turn.serving
      await finish()
    })
  }

  // The coordinator's packet had headroom when sent, but arrives after transit has spent it: the
  // guest counts from its greeting, so the time spent in transit is gone.
  const IN_TRANSIT_MS = 600

  test('a turn whose time left ran out in transit waits for no record and still reports', async (t) => {
    const scope = testScope(t)
    const clock = detailClock(t, scope)
    const { files, trace, finish } = tracedFiles(scope)
    const root = await guestRoot(scope)
    const command = directTurn()
    const turn = await pairedGuestSocket(scope, root)
    const serving = serveGuestTurn(traceFinalFrame(turn.socket, trace), {
      ...guestOptions(scope, root),
      runNative: failsWithRecord(),
      journalFiles: files,
    })
    scope.start(serving)
    await turn.coordinator.frame()
    // Sent with 500 ms beyond the report reserve, arriving with 100 ms less than the reserve.
    const sentMs = DETAIL_REPORT_RESERVE_MS + IN_TRANSIT_MS - 100
    clock.advance(IN_TRANSIT_MS)
    turn.coordinator.send({ ...command, deadline_ms: sentMs })
    assert.deepEqual(await turn.coordinator.frame(), finalFrame)
    assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0))
    await serving
    assert.deepEqual(clock.delays, [], 'no wait for the record')
    await finish()
  })

  test('a probe whose time left ran out in transit reads no record and answers from the outcome', async (t) => {
    const scope = testScope(t)
    const root = await guestRoot(scope)
    const command = directTurn()
    const directory = join(root, 'sessions', command.lineage)
    await fs.mkdir(directory, { recursive: true })
    const entry = join(directory, command.attemptId + '-1')
    await writeFile(entry, commandDigest(command) + '\nagent_turn_failed\n')
    await writeFile(
      entry + '.detail',
      commandDigest(command) + '\n{"cause":"agent_frame_capacity"}\n',
    )
    const clock = detailClock(t, scope)
    let opened = false
    const files: JournalFiles = {
      ...fs,
      open: async (file, flags, mode) => {
        opened ||= String(file).endsWith('.detail')
        return fs.open(file, flags, mode)
      },
    }
    const probe = await pairedGuestSocket(scope, root)
    const probing = serveGuestTurn(probe.socket, {
      ...guestOptions(scope, root),
      journalFiles: files,
    })
    scope.start(probing)
    await probe.coordinator.frame()
    // Sent with room for the answer's reserve and a read, arriving with less than the reserve.
    const sentMs = DETAIL_ANSWER_RESERVE_MS + IN_TRANSIT_MS - 100
    clock.advance(IN_TRANSIT_MS)
    probe.coordinator.send({ inspectTerminal: command, deadline_ms: sentMs })
    assert.deepEqual(await probe.coordinator.frame(), { terminalOutcome: 'agent_turn_failed' })
    await probing
    assert.equal(opened, false, 'the record is never opened')
    assert.deepEqual(clock.delays, [])
  })

  /**
   * Holds the callback of the guest's final-frame write on `socket` until `release`, writing the
   * bytes at once, or with `fail` reports that error to it and writes nothing. The socket stays
   * open either way, so its close handler can't stand in for what the guest does next.
   */
  function heldFinalWrite<Socket extends TLSSocket>(
    scope: TestScope,
    socket: Socket,
    trace: string[],
    fail?: Error,
  ) {
    const write = socket.write.bind(socket) as (...args: unknown[]) => boolean
    const seen = deferred()
    const captured = deferred()
    // Sticky: a release before the callback arrives runs it as soon as it does; either way once.
    let released = false
    let parked: (() => void) | undefined
    const release = () => {
      released = true
      const run = parked
      parked = undefined
      run?.()
    }
    scope.onRelease(release)
    socket.write = ((...args: unknown[]) => {
      const callback = args.find((arg) => typeof arg === 'function') as
        ((error?: Error | null) => void) | undefined
      if (trace.includes('final_write') || !Buffer.from(args[0] as Buffer).includes('"failure"')) {
        return write(...args)
      }
      trace.push('final_write')
      seen.resolve()
      if (fail) {
        queueMicrotask(() => callback?.(fail))
        return false
      }
      return write(args[0], (error?: Error | null) => {
        parked = () => callback?.(error)
        captured.resolve()
        if (released) {
          release()
        }
      })
    }) as typeof socket.write
    return {
      socket,
      seen: seen.promise,
      /** Resolves once the socket has confirmed the write, so `release` has a callback to run. */
      captured: captured.promise,
      release,
    }
  }

  /** Notes in `trace` each start of a raw-output take and each discard. */
  function watchSink(t: TestContext, trace: string[]) {
    const take = RawOutputSink.prototype.take
    const discard = RawOutputSink.prototype.discard
    t.mock.method(RawOutputSink.prototype, 'take', function (this: RawOutputSink, waitMs?: number) {
      trace.push('take')
      return take.call(this, waitMs)
    })
    t.mock.method(RawOutputSink.prototype, 'discard', function (this: RawOutputSink) {
      trace.push('discard')
      return discard.call(this)
    })
  }

  test('capture finalization starts only once the final frame is written', async (t) => {
    const scope = testScope(t)
    const clock = detailClock(t, scope, { trailerTimers: true })
    const { files, trace, finish, reached } = tracedFiles(scope, 'rename')
    watchSink(t, trace)
    const root = await guestRoot(scope)
    const command = { ...directTurn(), ...HOST_BUDGET, raw_output: HOST_CAPTURE }
    const turn = await pairedGuestSocket(scope, root)
    const final = heldFinalWrite(scope, turn.socket, trace)
    const serving = serveGuestTurn(final.socket, {
      ...guestOptions(scope, root),
      runNative: failsWithRecord(),
      journalFiles: files,
    })
    scope.start(serving)
    await turn.coordinator.frame()
    turn.coordinator.send(command)
    // Publication held: the guest is in its detail wait, and nothing has started the record.
    await reached
    await clock.armed()
    await ioSettled()
    assert.ok(!trace.includes('take'), trace.join(' '))
    // Publication done and the final frame on the wire, its write not yet confirmed.
    await finish()
    await final.seen
    assert.deepEqual(await turn.coordinator.frame(), finalFrame)
    await final.captured
    await ioSettled()
    assert.ok(!trace.includes('take'), trace.join(' '))
    final.release()
    assert.deepEqual(await turn.coordinator.frame(), { raw_output: produced.record })
    assert.deepEqual(await turn.coordinator.end(), Buffer.alloc(0))
    await serving
    assert.ok(trace.indexOf('final_write') < trace.indexOf('take'), trace.join(' '))
    assert.ok(!trace.includes('discard'), trace.join(' '))
    const origins = clock.trailerTimers.map(({ origin }) => origin)
    assert.deepEqual(origins, ['guest take'])
  })

  test('a final frame whose write fails discards the record and takes none', async (t) => {
    const scope = testScope(t)
    detailClock(t, scope, { trailerTimers: true })
    const { files, trace, finish } = tracedFiles(scope)
    watchSink(t, trace)
    const root = await guestRoot(scope)
    const command = { ...directTurn(), ...HOST_BUDGET, raw_output: HOST_CAPTURE }
    const turn = await pairedGuestSocket(scope, root)
    const final = heldFinalWrite(scope, turn.socket, trace, new Error('write refused'))
    const serving = serveGuestTurn(final.socket, {
      ...guestOptions(scope, root),
      runNative: failsWithRecord(),
      journalFiles: files,
    })
    scope.start(serving)
    await turn.coordinator.frame()
    turn.coordinator.send(command)
    await assert.rejects(serving, /write refused/)
    // Still open: the discard came from the failed send, not from the connection closing.
    assert.equal(turn.socket.destroyed, false)
    assert.deepEqual(
      trace.filter((event) => event === 'final_write' || event === 'discard' || event === 'take'),
      ['final_write', 'discard'],
    )
    await finish()
  })

  test('a record whose setup throws leaves the report intact and rejects nothing unobserved', async (t) => {
    const scope = testScope(t)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    t.after(() => process.off('unhandledRejection', onUnhandled))
    const clock = detailClock(t, scope, { trailerTimers: true })
    const { files, trace } = tracedFiles(scope)
    const events: string[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (String(chunk).includes('journal_detail_unavailable')) {
        events.push(String(chunk).trim())
        return true
      }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write
    t.after(() => {
      process.stderr.write = write
    })
    // The entropy source fails where publication names its temporary file, at the test boundary.
    const randomBytes = crypto.randomBytes
    t.mock.method(crypto, 'randomBytes', ((...args: Parameters<typeof randomBytes>) => {
      if (new Error().stack?.includes('publishDetail')) {
        throw new Error('entropy_unavailable')
      }
      return randomBytes(...args)
    }) as typeof randomBytes)
    syncBuiltinESMExports()
    t.after(() => {
      t.mock.restoreAll()
      syncBuiltinESMExports()
    })
    const turn = await guestTurn(scope, files, trace)
    await turn.serving
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(turn.final, finalFrame)
    assert.deepEqual(turn.trailer, { raw_output: produced.record })
    assert.deepEqual(
      clock.trailerTimers.map(({ origin }) => origin),
      ['guest take'],
    )
    assert.deepEqual(unhandled, [])
    assert.deepEqual(events, ['{"event":"journal_detail_unavailable","reason":"setup"}'])
  })

  /**
   * A turn through the coordinator and the real plain guest, on a controlled clock: the guest's
   * failure lands `lead` ms before the turn's deadline (and, with `capture`, its capture cutoff),
   * with the record's rename held. Only the clock decides what the guest may spend, so a guest
   * that waits at all arms a detail timer.
   */
  async function nearDeadline(t: TestContext, lead: number, capture: boolean) {
    const scope = testScope(t)
    // The trailer's own timers wait for the clock too, so only real frames decide the trailer.
    const clock = detailClock(t, scope, { trailerTimers: true })
    const fixture = await bridgeFixture(scope)
    const root = await guestRoot(scope)
    const { files, finish } = tracedFiles(scope, 'rename')
    // A wait the guest arms ends only when the clock passes its deadline.
    void clock.armed().then(() => clock.advance(DETAIL_WRITE_BUDGET_MS))
    const turnMs = 60_000
    const deadline = clock.now + turnMs
    // As the session runner sets it: the capture cutoff a reserve before the turn's deadline.
    const sink = capture ? new RawOutputSink(deadline - RUNNER_CUTOFF_RESERVE_MS) : undefined
    // The coordinator's peer greets as the real plain guest on the API-key route does. The test
    // reads the command it is sent, checks the fields on that hop, and relays the command to a
    // real guest and the guest's frames back.
    const peer = await fixture.guest(true, 'claude', guestGreeting())
    const guest = await pairedGuestSocket(scope, root)
    const serving = serveGuestTurn(guest.socket, {
      ...guestOptions(scope, root),
      runNative: failsWithRecord(async () => {
        clock.now = deadline - lead
      }),
      journalFiles: files,
    })
    scope.start(serving)
    await guest.coordinator.frame()
    const context: SessionDriverContext = {
      identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
      manifest: guestManifest('shared-vm-agent/1', 'claude'),
      cwd: '/unused',
      signal: new AbortController().signal,
      deadline,
      recordChild: async () => {},
      ...(sink ? { rawOutput: sink } : {}),
    }
    const running = fixture.bridge.driver(coordinatorTurn, context).then(
      () => undefined,
      (error: unknown) => error,
    )
    scope.start(running)
    const sent = await peer.frames.read()
    assert.equal(sent.deadline_ms, turnMs, 'the turn time left, on the command hop')
    assert.deepEqual(
      sent.raw_output,
      capture ? { cutoff_ms: turnMs - RUNNER_CUTOFF_RESERVE_MS } : undefined,
      'the capture cutoff, on the command hop',
    )
    guest.coordinator.send(sent)
    await peer.frames.send(await guest.coordinator.frame())
    if (capture) {
      await peer.frames.send(await guest.coordinator.frame())
    }
    const settled = await running
    await serving
    await finish()
    return {
      settled,
      record: await sink?.take(),
      delays: clock.delays,
      trailerTimers: clock.trailerTimers,
    }
  }

  test('a failure inside the report reserve before the turn deadline waits for no record', async (t) => {
    const { settled, delays } = await nearDeadline(t, DETAIL_REPORT_RESERVE_MS - 1, false)
    assert.ok(settled instanceof NativeSessionError, String(settled))
    assert.equal(settled.code, 'agent_turn_failed')
    assert.equal((settled.cause as NativeSessionError | undefined)?.code, 'agent_frame_capacity')
    assert.deepEqual(delays, [])
  })

  test('a failure inside the report reserve before the capture cutoff still delivers its trailer', async (t) => {
    // Inside the report reserve before the capture cutoff (500 ms left), well outside it before the
    // turn deadline (2500 ms left): only the cutoff keeps the guest from waiting for its record.
    const lead = RUNNER_CUTOFF_RESERVE_MS + DETAIL_REPORT_RESERVE_MS / 2
    const beforeCutoff = lead - RUNNER_CUTOFF_RESERVE_MS
    assert.ok(beforeCutoff > 0 && beforeCutoff < DETAIL_REPORT_RESERVE_MS)
    assert.ok(lead > DETAIL_REPORT_RESERVE_MS + DETAIL_WRITE_BUDGET_MS)
    const { settled, record, delays, trailerTimers } = await nearDeadline(t, lead, true)
    assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
    assert.deepEqual(record, produced.record)
    assert.deepEqual(delays, [])
    // The guest's capture wait, the coordinator's source expiry and its trailer wait were all
    // held to the clock.
    const origins = trailerTimers.map(({ origin }) => origin)
    for (const origin of ['guest take', 'trailerSource', 'awaitTrailer'] as const) {
      assert.ok(origins.includes(origin), origins.join(' '))
    }
  })

  test('a failure with time to spare waits only what the reserve leaves', async (t) => {
    const { settled, delays } = await nearDeadline(t, DETAIL_REPORT_RESERVE_MS + 80, false)
    assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
    assert.deepEqual(delays, [80])
  })

  test("the fixture greeting is the real guest's", async (t) => {
    const scope = testScope(t)
    for (const provider of [undefined, 'claude', 'codex'] as const) {
      const root = await guestRoot(scope)
      const turn = await pairedGuestSocket(scope, root)
      const serving = serveGuestTurn(turn.socket, { ...guestOptions(scope, root), provider }).catch(
        () => undefined,
      )
      scope.start(serving)
      assert.deepEqual(await turn.coordinator.frame(), guestGreeting(provider), String(provider))
      turn.socket.destroy()
      await serving
    }
  })

  test("the coordinator sends an opted-in guest its turn's time left, and the record is kept", async (t) => {
    const scope = testScope(t)
    const clock = detailClock(t, scope)
    const fixture = await bridgeFixture(scope)
    // A fake guest greeting as the real plain guest on the API-key route does shows the field on
    // the wire.
    const peer = await fixture.guest(true, 'claude', guestGreeting())
    const turnMs = 60_000
    // The child write and the send gate each hold while the clock moves, as a slow durable write
    // and a dispatch wait do: the time left is sampled when the command is sent, not before.
    // `recorded` and `gateOpen` belong to the scope, so teardown opens them on every path.
    const recording = deferred()
    const recorded = scope.gate()
    const gating = deferred()
    const gateOpen = scope.gate()
    const context: SessionDriverContext = {
      identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
      manifest: guestManifest('shared-vm-agent/1', 'claude'),
      cwd: '/unused',
      signal: new AbortController().signal,
      deadline: clock.now + turnMs,
      recordChild: async () => {
        recording.resolve()
        await recorded.held
      },
      sendGate: async (send) => {
        gating.resolve()
        await gateOpen.held
        await send()
      },
    }
    const running = fixture.bridge.driver(coordinatorTurn, context).catch(() => undefined)
    scope.start(running)
    await recording.promise
    clock.advance(1_000)
    recorded.release()
    await gating.promise
    clock.advance(2_000)
    gateOpen.release()
    const sent = await peer.frames.read()
    assert.equal(sent.deadline_ms, turnMs - 3_000, 'the time left when the command is sent')
    await peer.frames.send({ failure: 'agent_turn_failed' })
    await running

    // The real guest, opted in, gets a useful budget: its rename is let through only once it is
    // waiting for the record, so the record is on disk before the report only if it waited.
    // The detail wait can end only by publication finishing, so no real file operation races it.
    const root = await guestRoot(scope)
    const { files, trace, finish } = tracedFiles(scope, 'rename')
    void clock.armed().then(finish)
    const connected = await fixture.connectGuest()
    const serving = serveGuestTurn(traceFinalFrame(connected, trace), {
      ...guestOptions(scope, root),
      runNative: failsWithRecord(),
      journalFiles: files,
    }).catch(() => undefined)
    scope.start(serving)
    const real = { ...context, identity: { ...context.identity, attemptId: randomUUID() } }
    const settled = await fixture.bridge.driver(coordinatorTurn, real).then(
      () => undefined,
      (error: unknown) => error,
    )
    await serving
    assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
    assert.deepEqual(clock.delays, [DETAIL_WRITE_BUDGET_MS])
    for (const event of ['directory_synced', 'final_frame']) {
      assert.ok(trace.includes(event), event + ' in ' + trace.join(' '))
    }
    assert.ok(trace.indexOf('directory_synced') < trace.indexOf('final_frame'), trace.join(' '))

    const replayed = {
      protocol,
      ...real.identity,
      manifest: real.manifest,
      instructions: coordinatorTurn.instructions,
      text: coordinatorTurn.text,
      tools: coordinatorTurn.tools,
    }
    // The guest turns a provider's error into an ordinary failure, so provider runs on the two
    // replays are counted outside the provider, not refused inside it.
    let replayRuns = 0
    const countedRun: typeof nativeTurn = async () => {
      replayRuns += 1
      throw new NativeSessionError('agent_turn_failed')
    }
    // The entry's record is recoverable: replayed with the field, the cause comes back.
    const negotiated = await pairedGuestSocket(scope, root)
    const negotiating = serveGuestTurn(negotiated.socket, {
      ...guestOptions(scope, root),
      runNative: countedRun,
    })
    scope.start(negotiating)
    await negotiated.coordinator.frame()
    negotiated.coordinator.send({ ...replayed, ...HOST_BUDGET })
    assert.deepEqual(await negotiated.coordinator.frame(), finalFrame)
    await negotiating

    // The same entry replayed without the field, as an older coordinator sends it: the outcome
    // alone, with the record never opened.
    const held = heldRead(scope, 'open')
    const replay = await pairedGuestSocket(scope, root)
    const replaying = serveGuestTurn(replay.socket, {
      ...guestOptions(scope, root),
      runNative: countedRun,
      journalFiles: held.files,
    })
    scope.start(replaying)
    await replay.coordinator.frame()
    replay.coordinator.send(replayed)
    assert.deepEqual(await replay.coordinator.frame(), { failure: 'agent_turn_failed' })
    await replaying
    assert.equal(held.opened(), false)
    assert.equal(replayRuns, 0, 'neither replay runs the provider')
  })

  test("a probe after a late lost report is told the turn's time left, and reads no record", async (t) => {
    const scope = testScope(t)
    const clock = detailClock(t, scope)
    const fixture = await bridgeFixture(scope)
    const root = await guestRoot(scope)
    const turnMs = 60_000
    const context: SessionDriverContext = {
      identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
      manifest: guestManifest('shared-vm-agent/1', 'claude'),
      cwd: '/unused',
      signal: new AbortController().signal,
      deadline: clock.now + turnMs,
      recordChild: async () => {},
    }
    // The turn's peer takes the command, then its report is lost late in the turn.
    // An upgraded guest, as the one that journals detail is: told the turn's time left beside the
    // command, which it journals without it.
    const peer = await fixture.guest(true, 'claude', guestGreeting())
    const running = fixture.bridge.driver(coordinatorTurn, context).then(
      () => undefined,
      (error: unknown) => error,
    )
    scope.start(running)
    const { deadline_ms: sent, ...command } = await peer.frames.read()
    assert.equal(sent, turnMs)
    const directory = join(root, 'sessions', context.identity.lineage)
    await fs.mkdir(directory, { recursive: true })
    const entry = join(directory, context.identity.attemptId + '-1')
    await writeFile(entry, commandDigest(command) + '\nagent_turn_failed\n')
    await writeFile(
      entry + '.detail',
      commandDigest(command) + '\n{"cause":"agent_frame_capacity"}\n',
    )
    clock.now = context.deadline! - 100
    // The replacement peer greets as an upgraded probe peer; the test reads the probe it is sent
    // and hands that same packet to a real guest, relaying the guest's answer back.
    const prober = await fixture.guest(true, 'claude', guestGreeting())
    peer.socket.destroy()
    const probe = await prober.frames.read()
    // The turn's 100 ms left, not the probe's own 45 s, beside the recorded command.
    assert.deepEqual(probe, { inspectTerminal: command, deadline_ms: 100 })
    // A real guest whose record read would stall: only those 100 ms keep it from reading.
    const held = heldRead(scope, 'open')
    const guest = await pairedGuestSocket(scope, root)
    const probing = serveGuestTurn(guest.socket, {
      ...guestOptions(scope, root),
      journalFiles: held.files,
    })
    scope.start(probing)
    await guest.coordinator.frame()
    guest.coordinator.send(probe)
    const answer = await guest.coordinator.frame()
    await probing
    assert.deepEqual(answer, { terminalOutcome: 'agent_turn_failed' })
    assert.equal(held.opened(), false)
    await prober.frames.send(answer)
    const settled = await running
    assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
    assert.equal(settled.cause, undefined)
  })

  type ReadStep = 'open' | 'read' | 'close'

  /**
   * File operations that hold one step of reading a detail record until `release`. The gate and
   * every read and close belong to the test's `scope`, so teardown lets the step go and joins them.
   */
  function heldRead(scope: TestScope, step: ReadStep) {
    const gate = scope.gate()
    const track = <T>(work: Promise<T>) => scope.start(work)
    const closed = deferred()
    const reached = deferred()
    let opened = false
    const files: JournalFiles = {
      ...fs,
      open: (file, flags, mode) => track(heldOpen(file, flags, mode)),
    }
    async function heldOpen(...[file, flags, mode]: Parameters<typeof fs.open>) {
      const record = String(file).endsWith('.detail') && flags === 'r'
      if (record) {
        opened = true
      }
      if (record && step === 'open') {
        reached.resolve()
        await gate.held
      }
      const handle = await fs.open(file, flags, mode)
      if (!record) {
        return handle
      }
      return Object.assign(Object.create(handle), {
        read: (...args: Parameters<typeof handle.read>) =>
          track(
            (async () => {
              if (step === 'read') {
                reached.resolve()
                await gate.held
              }
              return handle.read(...args)
            })(),
          ),
        close: () =>
          track(
            (async () => {
              if (step === 'close') {
                reached.resolve()
                await gate.held
              }
              await handle.close()
              closed.resolve()
            })(),
          ),
      })
    }
    return {
      files,
      release: gate.release,
      closed: closed.promise,
      reached: reached.promise,
      opened: () => opened,
    }
  }

  const journalCommand = { turn: '1', lineage: 'lineage', text: 'opening' }
  const claude = journalEnvelope('claude')

  /** A complete failed entry with its valid record. */
  async function recordedEntry(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'detail-budget-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'attempt-1')
    await journalTurn(path, journalCommand, async () => 'agent_turn_failed')
    await writeFile(
      path + '.detail',
      commandDigest(journalCommand) + '\n{"cause":"agent_frame_capacity"}\n',
    )
    return path
  }

  /** Logs `turn_end_field_dropped` events while `run` settles. */
  async function drops<T>(run: () => Promise<T>) {
    const events: unknown[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (String(chunk).includes('turn_end_field_dropped')) {
        events.push(JSON.parse(String(chunk)))
        return true
      }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write
    try {
      return { value: await run(), events }
    } finally {
      process.stderr.write = write
    }
  }

  const late = { event: 'turn_end_field_dropped', hop: 'journal', field: 'detail', reason: 'late' }
  const outcomeAlone = { outcome: 'agent_turn_failed' }

  /** The probe's and the replay's reads of the entry at `path`, the way the guest makes them. */
  function reads(path: string, signal = new AbortController().signal) {
    return [
      [
        'probe',
        (files: JournalFiles) =>
          awaitRecordedEnd(path, journalCommand, { envelope: claude, files, signal }),
      ],
      [
        'replay',
        (files: JournalFiles) =>
          journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
            envelope: claude,
            files,
            signal,
          }),
      ],
    ] as const
  }

  for (const step of ['open', 'read', 'close'] as const) {
    test(`a record whose ${step} stalls gives the outcome alone at the read budget`, async (t) => {
      const scope = testScope(t)
      const path = await recordedEntry(t)
      const clock = detailClock(t, scope)
      for (const [name, read] of reads(path)) {
        const held = heldRead(scope, step)
        const armedBefore = clock.delays.length
        let answered: unknown
        const reading = drops(() => read(held.files)).then((value) => (answered = value))
        scope.start(reading)
        await held.reached
        await clock.armed(armedBefore + 1)
        clock.advance(DETAIL_READ_BUDGET_MS - 1)
        await ioSettled()
        assert.equal(answered, undefined, `${name} still reading before the budget`)
        clock.advance(1)
        await reading
        assert.deepEqual(answered, { value: outcomeAlone, events: [late] }, name)
        // The late read still closes its handle once its I/O returns.
        held.release()
        await held.closed
      }
      assert.deepEqual(clock.delays, [DETAIL_READ_BUDGET_MS, DETAIL_READ_BUDGET_MS])
    })
  }

  test('a read with less than the budget left before its deadline gives up exactly then', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    const held = heldRead(scope, 'read')
    let answered: unknown
    const reading = drops(() =>
      journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
        envelope: claude,
        files: held.files,
        readBy: clock.now + allowance,
      }),
    ).then((value) => (answered = value))
    scope.start(reading)
    await held.reached
    await clock.armed()
    clock.advance(allowance - 1)
    await ioSettled()
    assert.equal(answered, undefined, 'still reading a millisecond before its allowance')
    clock.advance(1)
    await reading
    assert.deepEqual(answered, { value: outcomeAlone, events: [late] })
    assert.deepEqual(clock.delays, [allowance])
    held.release()
    await held.closed
  })

  /** A probe and a replay, each with a read deadline `allowance` after `start`. */
  function readsBy(path: string, readBy: number) {
    return [
      [
        'probe',
        (files: JournalFiles) =>
          awaitRecordedEnd(path, journalCommand, {
            envelope: claude,
            files,
            signal: new AbortController().signal,
            readBy,
          }),
      ],
      [
        'replay',
        (files: JournalFiles) =>
          journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
            envelope: claude,
            files,
            readBy,
          }),
      ],
    ] as const
  }

  test('a read that finishes after its deadline, before the overdue timer runs, is dropped as late', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const [name, read] of readsBy(path, clock.now + allowance)) {
      const start = clock.now
      const held = heldRead(scope, 'read')
      const reading = drops(() => read(held.files))
      scope.start(reading)
      await held.reached
      // The I/O wins the race against its timer, which never runs, but returns past the deadline.
      clock.now = start + allowance + 1
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a pause between computing the read deadline and arming its timer only shortens the wait', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const [name, read] of readsBy(path, clock.now + allowance)) {
      const start = clock.now
      const armedBefore = clock.delays.length
      const held = heldRead(scope, 'read')
      // The clock moves 10 ms just after the read takes its deadline.
      clock.stepAfterNextRead(10)
      const reading = drops(() => read(held.files))
      scope.start(reading)
      await held.reached
      await clock.armed(armedBefore + 1)
      assert.equal(clock.delays.at(-1), allowance - 10, `${name}: the timer gets what is left`)
      // Past the one deadline, though within an allowance counted again from the later reading.
      clock.now = start + allowance + 5
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a pause after the read is checked, before its fields are used, drops it as late', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const [name, read] of readsBy(path, clock.now + allowance)) {
      const start = clock.now
      const held = heldRead(scope, 'read')
      const reading = drops(() => read(held.files))
      scope.start(reading)
      await held.reached
      // `settledBy` reads the clock a millisecond before the deadline and keeps the read; a pause
      // then carries the clock past it before the reader uses the fields.
      clock.now = start + allowance - 1
      clock.stepAfterNextRead(6)
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a deadline crossed while the record is being decoded drops it as late', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const name of ['probe', 'replay']) {
      const start = clock.now
      const held = heldRead(scope, 'read')
      // Decoding the fields takes the clock past the deadline the read itself still met.
      const envelope = {
        ...claude,
        read: (...args: Parameters<typeof claude.read>) => {
          clock.now = start + allowance + 1
          return claude.read(...args)
        },
      }
      const options = { envelope, files: held.files, readBy: start + allowance }
      const reading = drops(() =>
        name === 'probe'
          ? awaitRecordedEnd(path, journalCommand, {
              ...options,
              signal: new AbortController().signal,
            })
          : journalTurnEnd(
              path,
              journalCommand,
              async () => assert.fail('executed twice'),
              options,
            ),
      )
      scope.start(reading)
      await held.reached
      clock.now = start + allowance - 1
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a probe aborted while its record read is held answers at once from the outcome', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    // No detail timer runs, so only the abort ends the read.
    detailClock(t, scope)
    for (const index of [0, 1]) {
      const aborting = new AbortController()
      const held = heldRead(scope, 'read')
      const [name, read] = reads(path, aborting.signal)[index]
      const answer = drops(() => read(held.files))
      scope.start(answer)
      await held.reached
      aborting.abort()
      assert.deepEqual(await answer, { value: outcomeAlone, events: [late] }, name)
      held.release()
      await held.closed
    }
  })

  test('a late replacement peer answers from the outcome without reading the record', async (t) => {
    const scope = testScope(t)
    const root = await guestRoot(scope)
    const command = {
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest: guestManifest('shared-vm-agent/1', 'claude'),
      text: 'Opening',
      instructions: 'Rules',
      tools: [],
    }
    const directory = join(root, 'sessions', command.lineage)
    await fs.mkdir(directory, { recursive: true })
    const entry = join(directory, command.attemptId + '-1')
    await writeFile(entry, commandDigest(command) + '\nagent_turn_failed\n')
    await writeFile(
      entry + '.detail',
      commandDigest(command) + '\n{"cause":"agent_frame_capacity"}\n',
    )
    const clock = detailClock(t, scope)
    const held = heldRead(scope, 'open')
    const probe = await pairedGuestSocket(scope, root)
    const probing = serveGuestTurn(probe.socket, {
      ...guestOptions(scope, root),
      journalFiles: held.files,
    })
    scope.start(probing)
    await probe.coordinator.frame()
    // About 100 ms left: less than the answer's reserve.
    probe.coordinator.send({ inspectTerminal: command, deadline_ms: 100 })
    assert.deepEqual(await probe.coordinator.frame(), { terminalOutcome: 'agent_turn_failed' })
    await probing
    assert.equal(held.opened(), false)
    assert.deepEqual(clock.delays, [])
  })

  test('a record read in time is recovered by the probe and the replay', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    // The read's timer never runs, so only the read's own I/O settles it.
    detailClock(t, scope)
    const recovered = { outcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }
    for (const [name, read] of reads(path)) {
      assert.deepEqual(await read(fs), recovered, name)
    }
  })
})
