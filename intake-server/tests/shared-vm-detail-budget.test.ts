// The rule for a failed turn's detail record: its I/O is optional and bounded on both sides, so
// losing the detail never delays, drops or changes the outcome, the report or the trailer.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { trailerSource } from '#/agents/shared-vm/raw-output-trailer.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import {
  awaitRecordedEnd,
  commandDigest,
  DETAIL_READ_BUDGET_MS,
  DETAIL_WRITE_BUDGET_MS,
  journalTurn,
  journalTurnEnd,
  type JournalFiles,
  type JournalOptions,
} from '#/agents/shared-vm/journal.ts'
import { journalEnvelope } from '#/agents/shared-vm/turn-end.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import {
  deferred,
  guestManifest,
  guestOptions,
  guestRoot,
  pairedGuestSocket,
} from './support/vm-hops.ts'

/** Room for a loaded test machine on top of a budget; a step held past it never settles. */
const SLACK_MS = 1500

// Produced on the plain route: a line over the frame limit (child-lifecycle.ts:574).
const failed = () =>
  new NativeSessionError('agent_turn_failed', {
    cause: new NativeSessionError('agent_frame_capacity'),
  })
const finalFrame = { failure: 'agent_turn_failed', cause: 'agent_frame_capacity' }
const outcomeAlone = { terminalOutcome: 'agent_turn_failed' }
const withCause = { ...outcomeAlone, cause: 'agent_frame_capacity' }

function capture(): RawOutputCaptureDto {
  return {
    stdout: {
      text: 'hello',
      bytes_read: 5,
      bytes_kept: 5,
      bytes_omitted: 0,
      bytes_refused: 0,
      lines_read: 1,
      lines_omitted: 0,
    },
    stderr: { text: '', bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 },
    redactions: 0,
    incomplete: false,
  }
}

/** A provider runner that leaves a raw-output record and then fails. */
const failsWithRecord: typeof nativeTurn = async (context) => {
  context.rawOutput?.collect(trailerSource('claude', Promise.resolve(capture())))
  throw failed()
}

type WriteStep = 'create' | 'write' | 'sync' | 'close' | 'rename' | 'directory_sync'

/**
 * The guest's journal I/O with a shared trace, holding one step of the record's publication
 * until `release`. The entry's second sync is its outcome line's.
 */
function tracedFiles(held?: WriteStep) {
  const trace: string[] = []
  const timing = { outcomeSyncedAt: 0 }
  const gate = deferred()
  const reached = deferred()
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
            timing.outcomeSyncedAt = performance.now()
          }
          if (directory) {
            trace.push('directory_synced')
          }
        },
        close: async () => {
          if (temporary) {
            await hold('close')
          }
          await handle.close()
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
  return { files, trace, timing, release: gate.resolve, reached: reached.promise }
}

/** A negotiated failed turn through the real plain guest, with its journal I/O replaced. */
async function guestTurn(
  t: TestContext,
  io: Pick<JournalOptions, 'files' | 'temporaryName'>,
  trace: string[],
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
    runNative: failsWithRecord,
    journalIo: io,
  })
  await turn.coordinator.frame()
  turn.coordinator.send({ ...command, raw_output: { cutoff_ms: 10_000 } })
  const final = await turn.coordinator.frame()
  trace.push('final_frame')
  const reportedAt = performance.now()
  const trailer = await turn.coordinator.frame()
  const end = await turn.coordinator.end()
  const entry = join(root, 'sessions', command.lineage, command.attemptId + '-1')
  return { root, command, entry, final, trailer, end, reportedAt, serving }
}

for (const step of ['create', 'write', 'sync', 'close', 'rename', 'directory_sync'] as const) {
  test(`a record whose ${step} stalls doesn't hold the report, the trailer or the outcome`, async (t) => {
    const { files, trace, timing, release, reached } = tracedFiles(step)
    const turn = await guestTurn(t, { files }, trace)
    t.after(release)
    assert.deepEqual(turn.final, finalFrame)
    assert.deepEqual(turn.trailer, { raw_output: capture() })
    assert.deepEqual(turn.end, Buffer.alloc(0))
    // Publication reaches the held step, which never settles while the test runs.
    await reached
    const waited = turn.reportedAt - timing.outcomeSyncedAt
    assert.ok(waited < DETAIL_WRITE_BUDGET_MS + SLACK_MS, `reported ${waited} ms after the outcome`)
    assert.equal(
      await readFile(turn.entry, 'utf8'),
      commandDigest(turn.command) + '\nagent_turn_failed\n',
    )
    await turn.serving
  })
}

test('a record published in time is on disk before the report, and a probe recovers it', async (t) => {
  const { files, trace } = tracedFiles()
  const turn = await guestTurn(t, { files }, trace)
  await turn.serving
  // The report follows the record's publication, so a teardown after it keeps the record.
  assert.deepEqual(trace, [
    'outcome_synced',
    'record_open',
    'renamed',
    'directory_synced',
    'final_frame',
  ])
  assert.deepEqual(turn.final, finalFrame)
  const probe = await pairedGuestSocket(t, turn.root)
  const probing = serveGuestTurn(probe.socket, guestOptions(turn.root))
  await probe.coordinator.frame()
  probe.coordinator.send({ inspectTerminal: turn.command })
  assert.deepEqual(await probe.coordinator.frame(), withCause)
  await probing
})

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
  assert.deepEqual(turn.trailer, { raw_output: capture() })
  assert.deepEqual(unhandled, [])
  assert.deepEqual(events, ['{"event":"journal_detail_unavailable","reason":"setup"}'])
})

type ReadStep = 'open' | 'read' | 'close'

/** File operations that hold one step of reading a detail record until `release`. */
function heldRead(step: ReadStep) {
  const gate = deferred()
  const closed = deferred()
  const files: JournalFiles = {
    ...fs,
    open: async (file, flags, mode) => {
      const record = String(file).endsWith('.detail') && flags === 'r'
      if (record && step === 'open') {
        await gate.promise
      }
      const handle = await fs.open(file, flags, mode)
      if (!record) {
        return handle
      }
      return Object.assign(Object.create(handle), {
        read: async (...args: Parameters<typeof handle.read>) => {
          if (step === 'read') {
            await gate.promise
          }
          return handle.read(...args)
        },
        close: async () => {
          if (step === 'close') {
            await gate.promise
          }
          await handle.close()
          closed.resolve()
        },
      })
    },
  }
  return { files, release: gate.resolve, closed: closed.promise }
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

for (const step of ['open', 'read', 'close'] as const) {
  test(`a record whose ${step} stalls leaves the probe and the replay the outcome alone in time`, async (t) => {
    const path = await recordedEntry(t)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    t.after(() => process.off('unhandledRejection', onUnhandled))
    for (const [name, read] of [
      [
        'probe',
        (files: JournalFiles) =>
          awaitRecordedEnd(path, journalCommand, {
            envelope: claude,
            files,
            signal: AbortSignal.timeout(30_000),
          }),
      ],
      [
        'replay',
        (files: JournalFiles) =>
          journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
            envelope: claude,
            files,
          }),
      ],
    ] as const) {
      const held = heldRead(step)
      const started = performance.now()
      const { value, events } = await drops(() => read(held.files))
      const took = performance.now() - started
      assert.deepEqual(value, { outcome: 'agent_turn_failed' }, name)
      assert.ok(took < DETAIL_READ_BUDGET_MS + SLACK_MS, `${name} answered after ${took} ms`)
      assert.deepEqual(events, [late], name)
      // The late read still closes its handle once its I/O returns.
      held.release()
      await held.closed
    }
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
  })
}

test('a probe whose signal has ended answers from the outcome without opening the record', async (t) => {
  const path = await recordedEntry(t)
  const opened: string[] = []
  const files: JournalFiles = {
    ...fs,
    open: async (file, flags, mode) => {
      opened.push(String(file))
      return fs.open(file, flags, mode)
    },
  }
  const signal = AbortSignal.abort()
  const { value, events } = await drops(() =>
    awaitRecordedEnd(path, journalCommand, { envelope: claude, files, signal }),
  )
  assert.deepEqual(value, { outcome: 'agent_turn_failed' })
  assert.deepEqual(events, [late])
  assert.deepEqual(
    opened.filter((name) => name.endsWith('.detail')),
    [],
  )
})

test('a record read in time is recovered by the probe and the replay', async (t) => {
  const path = await recordedEntry(t)
  const recovered = { outcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }
  assert.deepEqual(
    await awaitRecordedEnd(path, journalCommand, {
      envelope: claude,
      signal: AbortSignal.timeout(30_000),
    }),
    recovered,
  )
  assert.deepEqual(
    await journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
      envelope: claude,
    }),
    recovered,
  )
})
