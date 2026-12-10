// The rule for a failed turn's detail record: its I/O is optional and bounded on both sides, by
// what the host says it has left, so losing the detail never delays, drops or changes the outcome,
// the report or the trailer.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentChild, DEFAULT_LIMITS } from '#/agents/child.ts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { RawOutputRecorder, RawOutputSink } from '#/agents/raw-output.ts'
import { trailerSource } from '#/agents/shared-vm/raw-output-trailer.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import {
  awaitRecordedEnd,
  commandDigest,
  DETAIL_ANSWER_RESERVE_MS,
  DETAIL_READ_BUDGET_MS,
  DETAIL_REPORT_RESERVE_MS,
  DETAIL_WRITE_BUDGET_MS,
  detailBudgetMs,
  journalTurn,
  journalTurnEnd,
  settledWithin,
  type JournalFiles,
  type JournalOptions,
} from '#/agents/shared-vm/journal.ts'
import { journalEnvelope } from '#/agents/shared-vm/turn-end.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import {
  bridgeFixture,
  coordinatorTurn,
  deferred,
  guestManifest,
  guestOptions,
  guestRoot,
  HOST_BUDGET,
  pairedGuestSocket,
} from './support/vm-hops.ts'

// A line over the frame limit, the failure the plain route produces with a cause
// (child-lifecycle.ts:574), and the raw-output record the real recorder keeps for it: the child
// reports the refused bytes before it fails (child.ts:198–200, raw-output.ts:264–267).
async function frameLimitFailure() {
  const recorder = new RawOutputRecorder({
    provider: 'claude',
    route: { kind: 'text' },
    secrets: [],
  })
  const child = new AgentChild(
    process.execPath,
    ['-e', `process.stdout.write('y'.repeat(${DEFAULT_LIMITS.frameBytes + 1024}) + '\\n')`],
    tmpdir(),
    { PATH: process.env.PATH },
    new AbortController().signal,
    'lines',
    DEFAULT_LIMITS,
    undefined,
    { tap: recorder, providerIsChild: true },
  )
  let failure: unknown
  try {
    while ((await child.next()) !== undefined) {
      /* read everything */
    }
  } catch (error) {
    failure = error
  } finally {
    await child.close()
  }
  assert.ok(failure instanceof NativeSessionError && failure.code === 'agent_frame_capacity')
  const record = await recorder.finalize(new AbortController().signal, performance.now() + 60_000)
  assert.ok(record && record.stdout.bytes_refused > DEFAULT_LIMITS.frameBytes)
  return { cause: failure, record }
}

const produced = await frameLimitFailure()
const finalFrame = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
const withCause = { terminalOutcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }

/** The provider runner of a turn whose CLI failed that way, leaving that record. */
function failsWithRecord(before?: () => Promise<unknown>): typeof nativeTurn {
  return async (context) => {
    await before?.()
    context.rawOutput?.collect(trailerSource('claude', Promise.resolve(produced.record)))
    throw new NativeSessionError('agent_turn_failed', { cause: produced.cause })
  }
}

/**
 * Records each timer `settledWithin` arms, with its delay, while the test runs; `armed` resolves
 * at the first. With `fire: false` those timers never run, so a detail wait or read ends only
 * when its I/O does, while every other timer, the bridge's included, keeps real time.
 */
function detailTimers(t: TestContext, { fire = true } = {}) {
  const delays: number[] = []
  const first = deferred()
  const original = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', ((
    callback: () => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (new Error().stack?.includes('settledWithin')) {
      delays.push(ms ?? 0)
      first.resolve()
      if (!fire) {
        // Cleared by `settledWithin` once its task settles.
        return original(() => {}, 2 ** 31 - 1)
      }
    }
    return original(callback, ms, ...rest)
  }) as typeof setTimeout)
  // Not enumerable, so the delays still compare as a plain array.
  Object.defineProperty(delays, 'armed', { value: first.promise, enumerable: false })
  return delays as number[] & { armed: Promise<void> }
}

/**
 * A controlled `performance.now()`, which every deadline in the guest, the journal and the
 * coordinator reads: it stands still until the test sets it.
 */
function controlledClock(t: TestContext, start = 1_000_000) {
  const clock = { now: start }
  t.mock.method(performance, 'now', () => clock.now)
  return clock
}

test('the budget is what the reply can spare, capped, and none without a known deadline', () => {
  const now = 10_000
  const write = (deadline: number | undefined, cutoff?: number) =>
    detailBudgetMs(now, DETAIL_WRITE_BUDGET_MS, DETAIL_REPORT_RESERVE_MS, deadline, cutoff)
  assert.equal(write(undefined), 0, 'an older coordinator sends no deadline')
  assert.equal(write(now + 60_000), DETAIL_WRITE_BUDGET_MS)
  assert.equal(write(now + DETAIL_REPORT_RESERVE_MS + 120), 120)
  assert.equal(write(now + 60_000, now + DETAIL_REPORT_RESERVE_MS + 80), 80, 'the cutoff is nearer')
  assert.equal(write(now + DETAIL_REPORT_RESERVE_MS - 1), 0, 'spent')
  assert.equal(write(now + 60_000, now + 500), 0, 'a spent cutoff')
  const read = (deadline: number) =>
    detailBudgetMs(now, DETAIL_READ_BUDGET_MS, DETAIL_ANSWER_RESERVE_MS, deadline)
  assert.equal(read(now + 45_000), DETAIL_READ_BUDGET_MS)
  assert.equal(read(now + 100), 0, 'a late peer')
})

test('a bounded wait arms one timer for its budget, and none when there is no time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const never = new Promise<void>(() => {})
  let result: unknown
  void settledWithin(never, DETAIL_WRITE_BUDGET_MS).then((value) => (result = value))
  t.mock.timers.tick(DETAIL_WRITE_BUDGET_MS - 1)
  await Promise.resolve()
  assert.equal(result, undefined, 'still waiting one millisecond before the budget')
  t.mock.timers.tick(1)
  await new Promise((resolve) => process.nextTick(resolve))
  assert.deepEqual(result, { settled: false })
  t.mock.timers.reset()
  const delays = detailTimers(t)
  assert.deepEqual(await settledWithin(never, 0), { settled: false })
  assert.deepEqual(delays, [])
})

type WriteStep = 'create' | 'write' | 'sync' | 'close' | 'rename' | 'directory_sync'

/**
 * The guest's journal I/O with a shared trace, holding one step of the record's publication
 * until `release`. With `holdEntryClose`, the entry's close waits until publication has opened
 * the record, or two seconds, so the trace shows which came first.
 */
function tracedFiles(held?: WriteStep, holdEntryClose = false) {
  const trace: string[] = []
  const gate = deferred()
  const reached = deferred()
  const recordOpened = deferred()
  const published = deferred()
  let entrySyncs = 0
  let renamed = false
  const hold = async (step: WriteStep) => {
    if (step === held) {
      trace.push('held:' + step)
      reached.resolve()
      await gate.promise
    }
  }
  const files: JournalFiles = {
    ...fs,
    open: async (file, flags, mode) => {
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
        writeFile: async (data: string) => {
          if (temporary) {
            await hold('write')
          }
          return handle.writeFile(data)
        },
        sync: async () => {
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
        },
        close: async () => {
          if (temporary) {
            await hold('close')
          }
          if (entry && holdEntryClose) {
            trace.push('entry_close')
            await Promise.race([recordOpened.promise, delayMs(2000)])
          }
          await handle.close()
          if (entry) {
            trace.push('entry_closed')
          }
        },
      })
    },
    rename: async (from, to) => {
      await hold('rename')
      await fs.rename(from, to)
      renamed = true
      trace.push('renamed')
    },
  }
  /** Lets the held step go and waits for publication to finish, before the test's cleanup. */
  const finish = async () => {
    gate.resolve()
    await published.promise
  }
  return { files, trace, release: gate.resolve, finish, reached: reached.promise }
}

function delayMs(ms: number) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms))
}

/** A negotiated failed turn through the real plain guest, with its journal I/O replaced. */
async function guestTurn(
  t: TestContext,
  io: Pick<JournalOptions, 'files' | 'temporaryName'>,
  trace: string[],
  budget: Record<string, unknown> = HOST_BUDGET,
  cutoffMs = 10_000,
) {
  const root = await guestRoot(t)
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
  const turn = await pairedGuestSocket(t, root)
  const serving = serveGuestTurn(turn.socket, {
    ...guestOptions(root),
    runNative: failsWithRecord(),
    journalIo: io,
  })
  await turn.coordinator.frame()
  turn.coordinator.send({ ...command, ...budget, raw_output: { cutoff_ms: cutoffMs } })
  const final = await turn.coordinator.frame()
  trace.push('final_frame')
  const trailer = await turn.coordinator.frame()
  const end = await turn.coordinator.end()
  const entry = join(root, 'sessions', command.lineage, command.attemptId + '-1')
  return { root, command, entry, final, trailer, end, serving }
}

for (const step of ['create', 'write', 'sync', 'close', 'rename', 'directory_sync'] as const) {
  test(`a record whose ${step} stalls waits its budget, then the report and trailer go out`, async (t) => {
    const delays = detailTimers(t)
    const { files, trace, finish, reached } = tracedFiles(step)
    const turn = await guestTurn(t, { files }, trace)
    // Publication reaches the held step, which never settles while the test runs.
    await reached
    assert.deepEqual(turn.final, finalFrame)
    assert.deepEqual(turn.trailer, { raw_output: produced.record })
    assert.deepEqual(turn.end, Buffer.alloc(0))
    assert.deepEqual(delays, [DETAIL_WRITE_BUDGET_MS], 'one wait, for the whole budget')
    assert.equal(
      await readFile(turn.entry, 'utf8'),
      commandDigest(turn.command) + '\nagent_turn_failed\n',
    )
    await turn.serving
    await finish()
  })
}

test('publication starts before the entry is closed, and a record in time precedes the report', async (t) => {
  // The detail wait can end only by publication finishing, and the rename is let through only
  // once the guest is waiting: no real file operation races a live timer.
  const delays = detailTimers(t, { fire: false })
  const { files, trace, finish } = tracedFiles('rename', true)
  void delays.armed.then(finish)
  const turn = await guestTurn(t, { files }, trace)
  await turn.serving
  assert.deepEqual(delays, [DETAIL_WRITE_BUDGET_MS])
  // The required order only: the outcome is synced before publication starts, publication starts
  // before the entry's close, and a record published within the budget is on disk before the
  // report, so a teardown after the report keeps it. The entry's close and the rename are
  // independent once publication has started, so their order isn't asserted.
  const at = (event: string) => {
    assert.ok(trace.includes(event), event + ' in ' + trace.join(' '))
    return trace.indexOf(event)
  }
  assert.ok(at('outcome_synced') < at('record_open'), trace.join(' '))
  assert.ok(at('record_open') < at('entry_close'), trace.join(' '))
  assert.ok(at('directory_synced') < at('final_frame'), trace.join(' '))
  assert.deepEqual(turn.final, finalFrame)
  const probe = await pairedGuestSocket(t, turn.root)
  const probing = serveGuestTurn(probe.socket, guestOptions(turn.root))
  await probe.coordinator.frame()
  probe.coordinator.send({ inspectTerminal: turn.command, ...HOST_BUDGET })
  assert.deepEqual(await probe.coordinator.frame(), withCause)
  await probing
})

for (const [name, budget, cutoffMs] of [
  ['an older coordinator sends no deadline', {}, 10_000],
  ['the deadline is spent', { deadline_ms: DETAIL_REPORT_RESERVE_MS - 1 }, 10_000],
  ['the capture cutoff is spent', HOST_BUDGET, DETAIL_REPORT_RESERVE_MS - 1],
] as const) {
  test(`a guest whose ${name} arms no wait and reports at once`, async (t) => {
    const delays = detailTimers(t)
    const { files, trace, finish, reached } = tracedFiles('rename')
    const turn = await guestTurn(t, { files }, trace, budget, cutoffMs)
    await reached
    assert.deepEqual(turn.final, finalFrame)
    assert.deepEqual(turn.trailer, { raw_output: produced.record })
    assert.deepEqual(delays, [])
    await turn.serving
    await finish()
  })
}

test('a record whose setup throws leaves the report intact and rejects nothing unobserved', async (t) => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))
  const { files, trace } = tracedFiles()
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
  const turn = await guestTurn(
    t,
    {
      files,
      temporaryName: () => {
        throw new Error('entropy_unavailable')
      },
    },
    trace,
  )
  await turn.serving
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(turn.final, finalFrame)
  assert.deepEqual(turn.trailer, { raw_output: produced.record })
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
  const clock = controlledClock(t)
  const delays = detailTimers(t)
  const fixture = await bridgeFixture(t)
  const root = await guestRoot(t)
  const { files, finish } = tracedFiles('rename')
  const turnMs = 60_000
  const deadline = clock.now + turnMs
  const sink = capture ? new RawOutputSink(deadline) : undefined
  const serving = serveGuestTurn(await fixture.connectGuest(), {
    ...guestOptions(root),
    runNative: failsWithRecord(async () => {
      clock.now = deadline - lead
    }),
    journalIo: { files },
  }).catch(() => undefined)
  const context: SessionDriverContext = {
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    manifest: guestManifest('shared-vm-agent/1', 'claude'),
    cwd: '/unused',
    signal: new AbortController().signal,
    deadline,
    recordChild: async () => {},
    ...(sink ? { rawOutput: sink } : {}),
  }
  const settled = await fixture.bridge.driver(coordinatorTurn, context).then(
    () => undefined,
    (error: unknown) => error,
  )
  await serving
  await finish()
  return { settled, record: await sink?.take(), delays }
}

test('a failure inside the report reserve before the turn deadline waits for no record', async (t) => {
  const { settled, delays } = await nearDeadline(t, DETAIL_REPORT_RESERVE_MS - 1, false)
  assert.ok(settled instanceof NativeSessionError, String(settled))
  assert.equal(settled.code, 'agent_turn_failed')
  assert.equal((settled.cause as NativeSessionError | undefined)?.code, 'agent_frame_capacity')
  assert.deepEqual(delays, [])
})

test('a failure inside the report reserve before the capture cutoff still delivers its trailer', async (t) => {
  const { settled, record, delays } = await nearDeadline(t, DETAIL_REPORT_RESERVE_MS - 1, true)
  assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
  assert.deepEqual(record, produced.record)
  assert.deepEqual(delays, [])
})

test('a failure with time to spare waits only what the reserve leaves', async (t) => {
  const { settled, delays } = await nearDeadline(t, DETAIL_REPORT_RESERVE_MS + 80, false)
  assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
  assert.deepEqual(delays, [80])
})

test("the coordinator sends an opted-in guest its turn's time left, and the record is kept", async (t) => {
  const clock = controlledClock(t)
  const fixture = await bridgeFixture(t)
  // A fake opted-in guest on the API-key route shows the field on the wire.
  const peer = await fixture.guest(false, 'claude', {
    claudeSubscription: false,
    deadline_ms: true,
  })
  const turnMs = 60_000
  const context: SessionDriverContext = {
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    manifest: guestManifest('shared-vm-agent/1', 'claude'),
    cwd: '/unused',
    signal: new AbortController().signal,
    deadline: clock.now + turnMs,
    recordChild: async () => {},
  }
  const running = fixture.bridge.driver(coordinatorTurn, context).catch(() => undefined)
  const sent = await peer.frames.read()
  assert.equal(sent.deadline_ms, turnMs)
  await peer.frames.send({ failure: 'agent_turn_failed' })
  await running

  // The real guest, opted in, gets a useful budget: its rename is let through only once it is
  // waiting for the record, so the record is on disk before the report only if it waited.
  // The detail wait can end only by publication finishing, so no real file operation races it.
  const delays = detailTimers(t, { fire: false })
  const root = await guestRoot(t)
  const { files, trace, finish } = tracedFiles('rename')
  void delays.armed.then(finish)
  const serving = serveGuestTurn(await fixture.connectGuest(), {
    ...guestOptions(root),
    runNative: failsWithRecord(),
    journalIo: { files },
  }).catch(() => undefined)
  const real = { ...context, identity: { ...context.identity, attemptId: randomUUID() } }
  const settled = await fixture.bridge.driver(coordinatorTurn, real).then(
    () => undefined,
    (error: unknown) => error,
  )
  trace.push('final_frame')
  await serving
  assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
  assert.deepEqual(delays, [DETAIL_WRITE_BUDGET_MS])
  assert.ok(trace.includes('directory_synced'), trace.join(' '))
  assert.ok(trace.indexOf('directory_synced') < trace.indexOf('final_frame'), trace.join(' '))

  const replayed = {
    protocol,
    ...real.identity,
    manifest: real.manifest,
    instructions: coordinatorTurn.instructions,
    text: coordinatorTurn.text,
    tools: coordinatorTurn.tools,
  }
  // The entry's record is recoverable: replayed with the field, the cause comes back.
  const negotiated = await pairedGuestSocket(t, root)
  const negotiating = serveGuestTurn(negotiated.socket, {
    ...guestOptions(root),
    runNative: async () => assert.fail('executed twice'),
  })
  await negotiated.coordinator.frame()
  negotiated.coordinator.send({ ...replayed, ...HOST_BUDGET })
  assert.deepEqual(await negotiated.coordinator.frame(), finalFrame)
  await negotiating

  // The same entry replayed without the field, as an older coordinator sends it: the outcome
  // alone, with the record never opened.
  const held = heldRead('open')
  t.after(held.release)
  const replay = await pairedGuestSocket(t, root)
  const replaying = serveGuestTurn(replay.socket, {
    ...guestOptions(root),
    runNative: async () => assert.fail('executed twice'),
    journalIo: { files: held.files },
  })
  await replay.coordinator.frame()
  replay.coordinator.send(replayed)
  assert.deepEqual(await replay.coordinator.frame(), { failure: 'agent_turn_failed' })
  await replaying
  assert.equal(held.opened(), false)
})

test("a probe after a late lost report is told the turn's time left, and reads no record", async (t) => {
  const clock = controlledClock(t)
  const fixture = await bridgeFixture(t)
  const root = await guestRoot(t)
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
  const peer = await fixture.guest(true, 'claude', { claudeSubscription: false })
  const running = fixture.bridge.driver(coordinatorTurn, context).then(
    () => undefined,
    (error: unknown) => error,
  )
  const command = await peer.frames.read()
  const directory = join(root, 'sessions', context.identity.lineage)
  await fs.mkdir(directory, { recursive: true })
  const entry = join(directory, context.identity.attemptId + '-1')
  await writeFile(entry, commandDigest(command) + '\nagent_turn_failed\n')
  await writeFile(
    entry + '.detail',
    commandDigest(command) + '\n{"cause":"agent_frame_capacity"}\n',
  )
  clock.now = context.deadline! - 100
  // A replacement peer whose record read would stall: only the turn's 100 ms left keeps it out.
  const held = heldRead('open')
  t.after(held.release)
  const probing = serveGuestTurn(await fixture.connectGuest(), {
    ...guestOptions(root),
    journalIo: { files: held.files },
  }).catch(() => undefined)
  peer.socket.destroy()
  const settled = await running
  await probing
  assert.ok(settled instanceof NativeSessionError && settled.code === 'agent_turn_failed')
  assert.equal(settled.cause, undefined)
  assert.equal(held.opened(), false)
})

type ReadStep = 'open' | 'read' | 'close'

/** File operations that hold one step of reading a detail record until `release`. */
function heldRead(step: ReadStep) {
  const gate = deferred()
  const closed = deferred()
  const reached = deferred()
  let opened = false
  const files: JournalFiles = {
    ...fs,
    open: async (file, flags, mode) => {
      const record = String(file).endsWith('.detail') && flags === 'r'
      if (record) {
        opened = true
      }
      if (record && step === 'open') {
        reached.resolve()
        await gate.promise
      }
      const handle = await fs.open(file, flags, mode)
      if (!record) {
        return handle
      }
      return Object.assign(Object.create(handle), {
        read: async (...args: Parameters<typeof handle.read>) => {
          if (step === 'read') {
            reached.resolve()
            await gate.promise
          }
          return handle.read(...args)
        },
        close: async () => {
          if (step === 'close') {
            reached.resolve()
            await gate.promise
          }
          await handle.close()
          closed.resolve()
        },
      })
    },
  }
  return {
    files,
    release: gate.resolve,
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
    const path = await recordedEntry(t)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const [name, read] of reads(path)) {
      const held = heldRead(step)
      let answered: unknown
      const reading = drops(() => read(held.files)).then((value) => (answered = value))
      await held.reached
      t.mock.timers.tick(DETAIL_READ_BUDGET_MS - 1)
      await delayImmediate()
      assert.equal(answered, undefined, `${name} still reading before the budget`)
      t.mock.timers.tick(1)
      await reading
      assert.deepEqual(answered, { value: outcomeAlone, events: [late] }, name)
      // The late read still closes its handle once its I/O returns.
      held.release()
      await held.closed
    }
  })
}

test('a read with less than the budget left before its deadline gives up exactly then', async (t) => {
  const path = await recordedEntry(t)
  const clock = controlledClock(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const allowance = 120
  const held = heldRead('read')
  let answered: unknown
  const reading = drops(() =>
    journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
      envelope: claude,
      files: held.files,
      readBy: clock.now + allowance,
    }),
  ).then((value) => (answered = value))
  await held.reached
  t.mock.timers.tick(allowance - 1)
  await delayImmediate()
  assert.equal(answered, undefined, 'still reading a tick before its allowance')
  t.mock.timers.tick(1)
  await reading
  assert.deepEqual(answered, { value: outcomeAlone, events: [late] })
  held.release()
  await held.closed
})

test('a read that finishes after its deadline, before the overdue timer runs, is dropped as late', async (t) => {
  const path = await recordedEntry(t)
  const clock = controlledClock(t)
  // The timer never runs, so only the I/O can settle the read: it wins the race, but late.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const allowance = 120
  for (const [name, read] of [
    [
      'probe',
      (files: JournalFiles) =>
        awaitRecordedEnd(path, journalCommand, {
          envelope: claude,
          files,
          signal: new AbortController().signal,
          readBy: clock.now + allowance,
        }),
    ],
    [
      'replay',
      (files: JournalFiles) =>
        journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
          envelope: claude,
          files,
          readBy: clock.now + allowance,
        }),
    ],
  ] as const) {
    const held = heldRead('read')
    const reading = drops(() => read(held.files))
    await held.reached
    clock.now += allowance + 1
    held.release()
    assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
    await held.closed
  }
})

function delayImmediate() {
  return new Promise((resolve) => setImmediate(resolve))
}

test('a probe aborted while its record read is held answers at once from the outcome', async (t) => {
  const path = await recordedEntry(t)
  // No timer can fire, so only the abort ends the read.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const index of [0, 1]) {
    const aborting = new AbortController()
    const held = heldRead('read')
    const [name, read] = reads(path, aborting.signal)[index]
    const answer = drops(() => read(held.files))
    await held.reached
    aborting.abort()
    assert.deepEqual(await answer, { value: outcomeAlone, events: [late] }, name)
    held.release()
    await held.closed
  }
})

test('a late replacement peer answers from the outcome without reading the record', async (t) => {
  const root = await guestRoot(t)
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
  const delays = detailTimers(t)
  const held = heldRead('open')
  t.after(held.release)
  const probe = await pairedGuestSocket(t, root)
  const probing = serveGuestTurn(probe.socket, {
    ...guestOptions(root),
    journalIo: { files: held.files },
  })
  await probe.coordinator.frame()
  // About 100 ms left: less than the answer's reserve.
  probe.coordinator.send({ inspectTerminal: command, deadline_ms: 100 })
  assert.deepEqual(await probe.coordinator.frame(), { terminalOutcome: 'agent_turn_failed' })
  await probing
  assert.equal(held.opened(), false)
  assert.deepEqual(delays, [])
})

test('a record read in time is recovered by the probe and the replay', async (t) => {
  const path = await recordedEntry(t)
  const recovered = { outcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }
  for (const [name, read] of reads(path)) {
    assert.deepEqual(await read(fs), recovered, name)
  }
})
