import { once, EventEmitter } from 'node:events'
import { beforeEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, join } from 'node:path'
import {
  awaitRecordedEnd,
  commandDigest,
  journalTurn,
  journalTurnEnd,
  MAX_JOURNAL_DETAIL_BYTES,
  recordedEnd,
  type JournalFiles,
} from '#/agents/shared-vm/journal.ts'
import { journalEnvelope, type TurnEnd } from '#/agents/shared-vm/turn-end.ts'
import { detailClock, pollClock, watchingEntry } from '#test/support/detail-clock.ts'
import { FIXTURES, PACKAGE_ROOT } from '#test/support/paths.ts'
import { testScope } from '#test/support/test-scope.ts'
import { describe } from 'node:test'

describe('journal', () => {
  // Every test reads records on one controlled clock: a detail read's timer never runs, so a read
  // ends by its own I/O, never by racing a live 200 ms timer. Entry waits keep their own timers.
  // The probe's poll is held to the test too (`pollClock`), and a probe's signal ends only when a
  // test aborts it, so no answer depends on a live timer.
  let polls: ReturnType<typeof pollClock>
  let clock: ReturnType<typeof detailClock>
  beforeEach((t) => {
    const context = t as TestContext
    const clocks = testScope(context)
    clock = detailClock(context, clocks)
    polls = pollClock(context, clocks)
  })

  test('an exact redelivery after a lost completion ACK returns the recorded outcome', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-journal-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    for (const outcome of [
      'done',
      'agent_login_required',
      'agent_turn_failed',
      'resume_unavailable',
    ] as const) {
      const path = join(root, outcome)
      assert.equal(await journalTurn(path, { turn: 1 }, async () => outcome), outcome)
      assert.equal(
        await journalTurn(path, { turn: 1 }, async () => assert.fail('executed twice')),
        outcome,
      )
      await assert.rejects(
        journalTurn(path, { turn: 2 }, async () => assert.fail('executed conflicting command')),
        /requires_reconciliation/,
      )
    }
  })

  test('a concurrent delivery and a restart after uncertain execution cannot launch again', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-journal-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'turn')
    const control = new EventEmitter()
    const started = once(control, 'started')
    const stop = once(control, 'stop')
    const launch = journalTurn(path, {}, async () => {
      control.emit('started')
      await stop
      throw new Error('guest_stopped')
    })
    await started
    await assert.rejects(
      journalTurn(path, {}, async () => assert.fail('duplicate launch')),
      /requires_reconciliation/,
    )
    control.emit('stop')
    await assert.rejects(launch, /guest_stopped/)
    await assert.rejects(
      journalTurn(path, {}, async () => assert.fail('restart replayed an uncertain launch')),
      /requires_reconciliation/,
    )
  })

  test('disconnect during final progress leaves reconciliation required even if the provider maps it to failure', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-disconnect-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'turn')
    const abort = new AbortController()
    await assert.rejects(
      journalTurn(
        path,
        {},
        async () => {
          abort.abort()
          return 'agent_turn_failed'
        },
        abort.signal,
      ),
      { name: 'AbortError' },
    )
    await assert.rejects(
      journalTurn(path, {}, async () => assert.fail('replayed')),
      /requires_reconciliation/,
    )
  })

  test('a terminal probe never creates or completes a journal, and verifies the exact command', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'turn-probe-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'journal')
    const command = { turn: '1', lineage: 'lineage', text: 'original' }
    await assert.rejects(recordedEnd(path, command), { code: 'ENOENT' })
    await assert.rejects(readFile(path), { code: 'ENOENT' })
    await journalTurn(path, command, async () => 'done')
    assert.deepEqual(await recordedEnd(path, command), { outcome: 'done' })
    const bytes = await readFile(path)
    await assert.rejects(
      recordedEnd(path, { ...command, text: 'changed' }),
      /requires_reconciliation/,
    )
    assert.deepEqual(await readFile(path), bytes)
  })

  // A guest's turn command, and the failed turn ends it records (guest-turn.ts). The memory kill is
  // a tool supervisor's entry, produced on the tool route (child-lifecycle.ts:533, read only there,
  // native-turn.ts:76–77); the Claude failed result's provider error is produced on either route
  // (session-adapters.ts:289–296).
  const command = { turn: '1', lineage: 'lineage', text: 'opening' }
  const memoryKill: TurnEnd = { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' }
  const failedResult: TurnEnd = {
    outcome: 'agent_turn_failed',
    providerError: { kind: 'rate_limit', result: 'error_during_execution', http_status: 429 },
  }
  const outcomeAlone: TurnEnd = { outcome: 'agent_turn_failed' }
  // The codec's journal rules for a Claude route, as the guest passes them.
  const claude = journalEnvelope('claude')

  async function journalRoot(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'turn-detail-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    return { root, path: join(root, 'attempt-1') }
  }

  /** The fixed events written to stderr while `run` settles, and its result. */
  async function withEvents<T>(run: () => Promise<T>) {
    const events: unknown[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      const line = chunk.toString()
      if (line.startsWith('{"event":')) {
        events.push(JSON.parse(line))
        return true
      }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write
    try {
      const value = await run()
      return { value, events }
    } finally {
      process.stderr.write = write
    }
  }

  /** The guest's probe read (guest-turn.ts) of a complete entry, under a signal that never ends. */
  function probed(path: string, files?: JournalFiles) {
    return awaitRecordedEnd(path, command, {
      envelope: claude,
      files,
      signal: new AbortController().signal,
    })
  }

  /**
   * The guest's probe read of an entry that never completes: the probe reads it, arms its poll, and
   * gives up only when the test then ends its signal, as the coordinator's closed connection does.
   */
  async function probedUntilAbandoned(path: string, files?: JournalFiles) {
    const abandoned = new AbortController()
    const target = polls.count + 1
    const probe = awaitRecordedEnd(path, command, {
      envelope: claude,
      files,
      signal: abandoned.signal,
    })
    void probe.catch(() => {})
    try {
      await polls.armedBefore(target, probe)
    } finally {
      abandoned.abort()
    }
    return probe
  }

  /** The guest's read of a replayed command (guest-turn.ts), which must not run the turn again. */
  function replayed(path: string, files?: JournalFiles) {
    return journalTurnEnd(path, command, async () => assert.fail('executed twice'), {
      envelope: claude,
      files,
    })
  }

  /** What a probe and a replayed command each read for the entry at `path`. */
  async function recovered(path: string, files?: JournalFiles) {
    const probe = await probed(path, files)
    const replay = await replayed(path, files)
    return { probe, replay }
  }

  /** `files` that also list each detail record (not temporary file) opened for reading. */
  function watchingDetail(files: JournalFiles = fs) {
    const opened: string[] = []
    const watched: JournalFiles = {
      ...files,
      open: async (file, flags, mode) => {
        if (String(file).endsWith('.detail') && flags === 'r') {
          opened.push(basename(String(file)))
        }
        return files.open(file, flags, mode)
      },
    }
    return { files: watched, opened }
  }

  const unavailable = (reason: string) => ({ event: 'journal_detail_unavailable', reason })
  const dropped = (reason: string) => ({
    event: 'turn_end_field_dropped',
    hop: 'journal',
    field: 'detail',
    reason,
  })

  /** The files in the journal's directory, by name. */
  async function entries(root: string) {
    return (await readdir(root)).sort()
  }

  test('a failed turn completes its entry, then publishes its detail record', async (t) => {
    const { root, path } = await journalRoot(t)
    const steps: string[] = []
    const files: JournalFiles = {
      ...fs,
      open: async (file, flags, mode) => {
        const handle = await fs.open(file, flags, mode)
        const name = basename(String(file))
        return Object.assign(Object.create(handle), {
          writeFile: async (data: string) => {
            steps.push(`write ${name.replace(/tmp-[0-9a-f]+$/, 'tmp')}: ${JSON.stringify(data)}`)
            return handle.writeFile(data)
          },
        })
      },
      rename: async (from, to) => {
        steps.push(`rename to ${basename(String(to))}`)
        return fs.rename(from, to)
      },
    }
    const end = await journalTurnEnd(path, command, async () => memoryKill, {
      envelope: claude,
      files,
    })
    assert.deepEqual(end, memoryKill)
    const digest = commandDigest(command)
    const record = digest + '\n' + '{"cause":"agent_memory_exhausted"}\n'
    assert.deepEqual(steps, [
      `write attempt-1: ${JSON.stringify(digest + '\n')}`,
      `write attempt-1: ${JSON.stringify('agent_turn_failed\n')}`,
      `write attempt-1.detail.tmp: ${JSON.stringify(record)}`,
      'rename to attempt-1.detail',
    ])
    // The journal keeps exactly the bytes an older guest reads.
    assert.equal(await readFile(path, 'utf8'), digest + '\nagent_turn_failed\n')
    assert.equal(await readFile(path + '.detail', 'utf8'), record)
    assert.deepEqual(await entries(root), ['attempt-1', 'attempt-1.detail'])
  })

  test('a probe and a replayed command return the recorded detail', async (t) => {
    for (const end of [memoryKill, failedResult]) {
      const { path } = await journalRoot(t)
      await journalTurnEnd(path, command, async () => end, { envelope: claude })
      const { events, value } = await withEvents(() => recovered(path))
      assert.deepEqual(value, { probe: end, replay: end })
      assert.deepEqual(events, [])
    }
  })

  test('a turn without detail writes no record and recovers its outcome alone', async (t) => {
    for (const end of [{ outcome: 'done' } as const, outcomeAlone]) {
      const { root, path } = await journalRoot(t)
      await journalTurnEnd(path, command, async () => end, { envelope: claude })
      assert.deepEqual(await entries(root), ['attempt-1'])
      const { events, value } = await withEvents(() => recovered(path))
      assert.deepEqual(value, { probe: end, replay: end })
      assert.deepEqual(events, [])
    }
  })

  test('an entry an older guest wrote recovers its outcome alone, with nothing logged', async (t) => {
    const { path } = await journalRoot(t)
    assert.equal(
      await journalTurn(path, command, async () => 'agent_turn_failed'),
      'agent_turn_failed',
    )
    const { events, value } = await withEvents(() => recovered(path))
    assert.deepEqual(value, { probe: outcomeAlone, replay: outcomeAlone })
    assert.deepEqual(events, [])
    // journalTurn keeps its string result for the deployment scripts.
    assert.equal(
      await journalTurn(path, command, async () => assert.fail('executed twice')),
      'agent_turn_failed',
    )
  })

  test("a record that is not this entry's valid detail is dropped and logged", async (t) => {
    const digest = commandDigest(command)
    const valid = '{"cause":"agent_memory_exhausted"}'
    const cases: [string, string, unknown[]][] = [
      [
        'oversized',
        digest + '\n' + valid + ' '.repeat(MAX_JOURNAL_DETAIL_BYTES) + '\n',
        [dropped('oversized')],
      ],
      ['no JSON line', digest + '\n', [dropped('malformed')]],
      ['a truncated JSON line', digest + '\n' + valid.slice(0, 10), [dropped('malformed')]],
      ['a JSON line without its newline', digest + '\n' + valid, [dropped('malformed')]],
      [
        'JSON that is not an object',
        digest + '\n["agent_memory_exhausted"]\n',
        [dropped('malformed')],
      ],
      ['an extra line', digest + '\n' + valid + '\n\n', [dropped('malformed')]],
      [
        "another command's digest",
        commandDigest({ turn: '2' }) + '\n' + valid + '\n',
        [dropped('other_command')],
      ],
      [
        'an unregistered cause',
        digest + '\n{"cause":"agent_invented_code"}\n',
        [
          {
            event: 'turn_end_field_dropped',
            hop: 'journal',
            field: 'cause',
            reason: 'unregistered',
          },
        ],
      ],
    ]
    for (const [name, record, expected] of cases) {
      const { path } = await journalRoot(t)
      await journalTurn(path, command, async () => 'agent_turn_failed')
      await writeFile(path + '.detail', record)
      const { events, value } = await withEvents(() => recovered(path))
      assert.deepEqual(value, { probe: outcomeAlone, replay: outcomeAlone }, name)
      // Once for the probe and once for the replay; no record text is logged.
      assert.deepEqual(events, [...expected, ...expected], name)
    }
  })

  test('a failed outcome line leaves the entry for reconciliation, with no record written', async (t) => {
    const { root, path } = await journalRoot(t)
    const files = faulty({ outcomeLine: 'nothing' })
    await assert.rejects(
      journalTurnEnd(path, command, async () => memoryKill, { envelope: claude, files }),
      /outcome_line_failed/,
    )
    assert.deepEqual(await entries(root), ['attempt-1'])
    await assert.rejects(probedUntilAbandoned(path), /turn_requires_reconciliation/)
    await assert.rejects(replayed(path), /turn_requires_reconciliation/)
  })

  test('an entry read while its detail is still being published recovers the outcome alone', async (t) => {
    const scope = testScope(t)
    const { path } = await journalRoot(t)
    const hold = scope.gate()
    const reached = scope.gate()
    const writing = journalTurnEnd(path, command, async () => memoryKill, {
      envelope: claude,
      files: faulty({ holdDetail: hold.held, reachedDetail: reached.release }),
    })
    scope.start(writing)
    // The outcome line is complete before the record is started.
    await reached.held
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\nagent_turn_failed\n')
    const { events, value } = await withEvents(() => recovered(path))
    assert.deepEqual(value, { probe: outcomeAlone, replay: outcomeAlone })
    assert.deepEqual(events, [])
    // Once published, a later read gets the detail.
    hold.release()
    assert.deepEqual(await writing, memoryKill)
    assert.deepEqual(await recovered(path), { probe: memoryKill, replay: memoryKill })
  })

  interface Faults {
    /** The detail publication step that fails. */
    detail?: 'create' | 'write' | 'sync' | 'rename' | 'directory_sync'
    /** After a failed directory sync: the removal fails, or the next directory sync does. */
    cleanup?: 'removal' | 'directory_sync'
    /** The outcome line: none of it written, part of it written, or written but not synced. */
    outcomeLine?: 'nothing' | 'partial' | 'unsynced'
    /** Held until released, before the outcome line is written. */
    holdOutcome?: Promise<void>
    /** Called when the outcome line is about to be written. */
    reachedOutcome?: () => void
    /** Held until released, while the detail's temporary file is created. */
    holdDetail?: Promise<void>
    /** Called when the detail's temporary file is about to be created. */
    reachedDetail?: () => void
    /** Closing a detail record opened for reading fails, after the handle is released. */
    detailClose?: boolean
  }

  /** File operations that fail at the given steps, as a full disk or a crash would. */
  function faulty(faults: Faults): JournalFiles {
    let published = false
    let journalWrites = 0
    let journalSyncs = 0
    let directorySyncs = 0

    const fail = (step: string) => {
      throw Object.assign(new Error(step + '_failed'), { code: 'EIO' })
    }

    return {
      ...fs,
      open: async (file, flags, mode) => {
        const name = String(file)
        const temporary = /\.detail\.tmp-[0-9a-f]+$/.test(name)
        if (temporary) {
          faults.reachedDetail?.()
          await faults.holdDetail
          if (faults.detail === 'create') {
            fail('create')
          }
        }
        const handle = await fs.open(file, flags, mode)
        const directory = flags === 'r' && !name.includes('attempt-1')
        const readingDetail = flags === 'r' && name.endsWith('.detail')
        return Object.assign(Object.create(handle), {
          close: async () => {
            await handle.close()
            if (readingDetail && faults.detailClose) {
              fail('close')
            }
          },
          writeFile: async (data: string) => {
            if (temporary && faults.detail === 'write') {
              await handle.writeFile(data.slice(0, 5))
              fail('write')
            }
            if (!temporary && !directory && journalWrites === 1) {
              faults.reachedOutcome?.()
              await faults.holdOutcome
            }
            if (!temporary && !directory && journalWrites++ === 1) {
              if (faults.outcomeLine === 'nothing') {
                fail('outcome_line')
              }
              if (faults.outcomeLine === 'partial') {
                await handle.writeFile(data.slice(0, 4))
                fail('outcome_line')
              }
            }
            return handle.writeFile(data)
          },
          sync: async () => {
            if (temporary && faults.detail === 'sync') {
              fail('sync')
            }
            if (directory && published) {
              directorySyncs += 1
              if (faults.detail === 'directory_sync' && directorySyncs === 1) {
                fail('directory_sync')
              }
              if (faults.cleanup === 'directory_sync' && directorySyncs === 2) {
                fail('directory_sync')
              }
            }
            if (
              !temporary &&
              !directory &&
              journalSyncs++ === 1 &&
              faults.outcomeLine === 'unsynced'
            ) {
              fail('outcome_sync')
            }
            return handle.sync()
          },
        })
      },
      rename: async (from, to) => {
        if (faults.detail === 'rename') {
          fail('rename')
        }
        await fs.rename(from, to)
        published = true
      },
      unlink: async (file) => {
        if (faults.cleanup === 'removal' && String(file).endsWith('.detail')) {
          fail('removal')
        }
        return fs.unlink(file)
      },
    }
  }

  test('a detail record that is not confirmed falls back to the outcome alone', async (t) => {
    for (const step of ['create', 'write', 'sync', 'rename', 'directory_sync'] as const) {
      const { root, path } = await journalRoot(t)
      const written = await withEvents(() =>
        journalTurnEnd(path, command, async () => memoryKill, {
          envelope: claude,
          files: faulty({ detail: step }),
        }),
      )
      // The live report keeps its detail; only the record is lost.
      assert.deepEqual(written.value, memoryKill, step)
      assert.deepEqual(written.events, [unavailable(step)], step)
      // The outcome line is still appended, and nothing is left at the final name.
      assert.equal(
        await readFile(path, 'utf8'),
        commandDigest(command) + '\nagent_turn_failed\n',
        step,
      )
      assert.equal((await entries(root)).includes('attempt-1.detail'), false, step)
      const read = await withEvents(() => recovered(path))
      assert.deepEqual(read.value, { probe: outcomeAlone, replay: outcomeAlone }, step)
      assert.deepEqual(read.events, [], step)
    }
  })

  test('after a failed directory sync, recovery follows what is at the final name', async (t) => {
    // The removal fails, so the confirmed record stays: both read its cause.
    const kept = await journalRoot(t)
    const written = await withEvents(() =>
      journalTurnEnd(kept.path, command, async () => memoryKill, {
        envelope: claude,
        files: faulty({ detail: 'directory_sync', cleanup: 'removal' }),
      }),
    )
    assert.deepEqual(written.events, [unavailable('directory_sync')])
    assert.deepEqual(await recovered(kept.path), { probe: memoryKill, replay: memoryKill })

    // A crash then loses the name: both read the outcome alone, with nothing logged.
    await rm(kept.path + '.detail')
    const lost = await withEvents(() => recovered(kept.path))
    assert.deepEqual(lost.value, { probe: outcomeAlone, replay: outcomeAlone })
    assert.deepEqual(lost.events, [])

    // The removal succeeds but its directory sync fails, and a crash brings the name back.
    const undone = await journalRoot(t)
    await withEvents(() =>
      journalTurnEnd(undone.path, command, async () => memoryKill, {
        envelope: claude,
        files: faulty({ detail: 'directory_sync', cleanup: 'directory_sync' }),
      }),
    )
    assert.deepEqual(await entries(undone.root), ['attempt-1'])
    await writeFile(
      undone.path + '.detail',
      commandDigest(command) + '\n{"cause":"agent_memory_exhausted"}\n',
    )
    assert.deepEqual(await recovered(undone.path), { probe: memoryKill, replay: memoryKill })
  })

  test('a temporary detail file is never read', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurn(path, command, async () => 'agent_turn_failed')
    await writeFile(
      path + '.detail.tmp-0123456789abcdef',
      commandDigest(command) + '\n{"cause":"agent_memory_exhausted"}\n',
    )
    const { events, value } = await withEvents(() => recovered(path))
    assert.deepEqual(value, { probe: outcomeAlone, replay: outcomeAlone })
    assert.deepEqual(events, [])
  })

  test('an abort while the detail is being written still completes the entry', async (t) => {
    const scope = testScope(t)
    const { path } = await journalRoot(t)
    const abort = new AbortController()
    let release = () => {}
    const holdDetail = new Promise<void>((resolve) => {
      release = resolve
    })
    let reachedDetail = () => {}
    const reached = new Promise<void>((resolve) => {
      reachedDetail = resolve
    })
    const writing = journalTurnEnd(path, command, async () => memoryKill, {
      signal: abort.signal,
      envelope: claude,
      files: faulty({ holdDetail, reachedDetail }),
    })
    scope.onRelease(release)
    scope.start(writing)
    // Abort once the turn is held in its detail write, then release it.
    await reached
    abort.abort()
    release()
    assert.deepEqual(await writing, memoryKill)
    assert.deepEqual(await recovered(path), { probe: memoryKill, replay: memoryKill })
  })

  test('a partial outcome line leaves the entry for reconciliation, with or without detail', async (t) => {
    for (const end of [memoryKill, outcomeAlone]) {
      const { root, path } = await journalRoot(t)
      await assert.rejects(
        journalTurnEnd(path, command, async () => end, {
          envelope: claude,
          files: faulty({ outcomeLine: 'partial' }),
        }),
        /outcome_line_failed/,
      )
      // The record comes after the outcome line, so none was written.
      assert.deepEqual(await entries(root), ['attempt-1'])
      const watched = watchingDetail()
      await assert.rejects(
        probedUntilAbandoned(path, watched.files),
        /turn_requires_reconciliation/,
      )
      await assert.rejects(replayed(path, watched.files), /turn_requires_reconciliation/)
      assert.deepEqual(watched.opened, [])
    }
  })

  test('an outcome line whose sync fails propagates before any detail, and a probe still reads it', async (t) => {
    const { path } = await journalRoot(t)
    await assert.rejects(
      journalTurnEnd(path, command, async () => memoryKill, {
        envelope: claude,
        files: faulty({ outcomeLine: 'unsynced' }),
      }),
      /outcome_sync_failed/,
    )
    // The known limit (#422): the unconfirmed line still reads as complete. No record was written.
    assert.deepEqual(await recovered(path), { probe: outcomeAlone, replay: outcomeAlone })
  })

  test('the deployment scripts load the journal with Node type stripping and read an entry with detail', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurnEnd(path, command, async () => memoryKill, { envelope: claude })
    // As guest-restart.sh and journal-recovery.sh run it: plain Node, no loader.
    const program = `
      import { journalTurn } from "./src/agents/shared-vm/journal.ts";
      const replayed = async () => { throw Error("attempt to replay completed turn"); };
      process.stdout.write(await journalTurn(process.argv[1], JSON.parse(process.argv[2]), replayed));
    `
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', program, path, JSON.stringify(command)],
      { cwd: PACKAGE_ROOT },
    )
    assert.equal(stdout, 'agent_turn_failed')
  })

  test('a probe that arrives before the outcome line waits for it, then reads the entry', async (t) => {
    const scope = testScope(t)
    const { path } = await journalRoot(t)
    const outcome = scope.gate()
    const reachedOutcome = scope.gate()
    const detail = scope.gate()
    const reachedDetail = scope.gate()
    const writing = journalTurnEnd(path, command, async () => memoryKill, {
      envelope: claude,
      files: faulty({
        holdOutcome: outcome.held,
        reachedOutcome: reachedOutcome.release,
        holdDetail: detail.held,
        reachedDetail: reachedDetail.release,
      }),
    })
    const probing = scope.onAbort(new AbortController())
    scope.start(writing)
    // The turn has passed its abort check; the entry holds only its digest.
    await reachedOutcome.held
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\n')
    const entry = watchingEntry(path)
    const watched = watchingDetail(entry.files)
    let settled = false
    const probe = awaitRecordedEnd(path, command, {
      envelope: claude,
      files: watched.files,
      signal: probing.signal,
    }).finally(() => {
      settled = true
    })
    scope.start(probe)
    // The probe read the incomplete entry and armed its poll instead of answering.
    await polls.armedBefore(1, probe)
    assert.equal(entry.state.reads, 1)
    assert.equal(settled, false)
    assert.deepEqual(watched.opened, [])
    // The outcome line completes the entry while the record is still held; the poll's next read,
    // with no abort, answers.
    outcome.release()
    await reachedDetail.held
    polls.fire()
    assert.deepEqual(await probe, outcomeAlone)
    assert.equal(entry.state.reads, 2)
    detail.release()
    assert.deepEqual(await writing, memoryKill)
    assert.deepEqual(await replayed(path), memoryKill)
  })

  test('an abandoned entry still requires reconciliation once the probe stops waiting', async (t) => {
    const scope = testScope(t)
    const digest = commandDigest(command)
    // The guest stopped after creating its entry, part way through its digest, after its digest,
    // or after its detail record: nothing completes the entry.
    const stops: [string, string, boolean][] = [
      ['an empty entry', '', false],
      ['part of the digest', digest.slice(0, 20), false],
      ['the digest', digest + '\n', false],
      // Injected: the guest writes a record only after the outcome line, so this guards the
      // reader against a record beside an incomplete entry.
      ['the digest and a detail record', digest + '\n', true],
    ]
    for (const [name, text, detail] of stops) {
      const { path } = await journalRoot(t)
      await writeFile(path, text)
      if (detail) {
        await writeFile(path + '.detail', digest + '\n{"cause":"agent_memory_exhausted"}\n')
      }
      const watched = watchingDetail()
      const bound = scope.onAbort(new AbortController())
      let settled: unknown
      const before = polls.count
      const probe = awaitRecordedEnd(path, command, {
        envelope: claude,
        files: watched.files,
        signal: bound.signal,
      }).then(
        () => 'answered',
        (error: Error) => error.message,
      )
      scope.start(probe)
      void probe.then((value) => (settled = value))
      // Each poll reads the entry again, finds it still incomplete, and arms another.
      for (const count of [1, 2, 3]) {
        await polls.armedBefore(before + count, probe)
        assert.equal(settled, undefined, name + ': still waiting')
        polls.fire()
      }
      await polls.armedBefore(before + 4, probe)
      // The probe's bound ends while a poll is armed: it gives up.
      bound.abort()
      assert.equal(await probe, 'turn_requires_reconciliation', name)
      assert.deepEqual(watched.opened, [], name)
      // The probe wrote nothing.
      assert.equal(await readFile(path, 'utf8'), text, name)
    }
  })

  test('a probe that arrives while the turn still runs reads the entry it completes within the wait', async (t) => {
    const scope = testScope(t)
    const { path } = await journalRoot(t)
    const running = scope.gate()
    const finish = scope.gate()
    const writing = journalTurnEnd(
      path,
      command,
      async () => {
        running.release()
        await finish.held
        return { outcome: 'done' } as const
      },
      { envelope: claude },
    )
    const probing = scope.onAbort(new AbortController())
    scope.start(writing)
    await running.held
    const entry = watchingEntry(path)
    let settled = false
    const probe = awaitRecordedEnd(path, command, {
      envelope: claude,
      files: entry.files,
      signal: probing.signal,
    }).finally(() => {
      settled = true
    })
    scope.start(probe)
    // The probe read the digest-only entry and armed its poll.
    await polls.armedBefore(1, probe)
    assert.equal(settled, false)
    finish.release()
    assert.deepEqual(await writing, { outcome: 'done' })
    polls.fire()
    assert.deepEqual(await probe, { outcome: 'done' })
    assert.equal(entry.state.reads, 2)
  })

  test("another command's entry requires reconciliation at once, without waiting", async (t) => {
    const { path } = await journalRoot(t)
    const other = commandDigest({ ...command, text: 'changed' })
    for (const text of [other + '\n', other + '\nagent_turn_failed\n']) {
      await writeFile(path, text)
      // The signal never ends, so only an answer without a poll settles it.
      await assert.rejects(
        awaitRecordedEnd(path, command, {
          envelope: claude,
          signal: new AbortController().signal,
        }),
        /turn_requires_reconciliation/,
      )
    }
    assert.equal(polls.count, 0)
  })

  test("a probe's read of a complete entry that returns after its wait's deadline is refused", async (t) => {
    const { path } = await journalRoot(t)
    await journalTurnEnd(path, command, async () => memoryKill, { envelope: claude })
    // The deadline passes while the read is in flight; the signal never ends, so only the
    // deadline, checked as the read is accepted, can refuse it.
    const slow: JournalFiles = {
      ...fs,
      open: async (file, flags, mode) => {
        const handle = await fs.open(file, flags, mode)
        return Object.assign(Object.create(handle) as typeof handle, {
          readFile: async (...args: Parameters<typeof handle.readFile>) => {
            const text = await handle.readFile(...args)
            clock.advance(10)
            return text
          },
        })
      },
    }
    const signal = new AbortController().signal
    const waitBy = performance.now() + 5
    await assert.rejects(
      awaitRecordedEnd(path, command, { envelope: claude, files: slow, signal, waitBy }),
      /turn_requires_reconciliation/,
    )
    // A deadline already passed starts no read at all; one still ahead answers.
    let opened = 0
    const counting: JournalFiles = { ...fs, open: (...args) => ((opened += 1), fs.open(...args)) }
    const passed = performance.now() - 1
    await assert.rejects(
      awaitRecordedEnd(path, command, {
        envelope: claude,
        files: counting,
        signal,
        waitBy: passed,
      }),
      /turn_requires_reconciliation/,
    )
    assert.equal(opened, 0)
    const ahead = performance.now() + 60_000
    assert.deepEqual(
      (await awaitRecordedEnd(path, command, { envelope: claude, signal, waitBy: ahead })).outcome,
      'agent_turn_failed',
    )
  })

  test('a probe stops waiting when its signal ends, as the closed connection ends it', async (t) => {
    const scope = testScope(t)
    const { path } = await journalRoot(t)
    await writeFile(path, commandDigest(command) + '\n')
    const closed = scope.onAbort(new AbortController())
    const probe = scope.start(
      awaitRecordedEnd(path, command, {
        envelope: claude,
        signal: closed.signal,
      }),
    )
    // The poll is armed; ending the signal interrupts it, and no poll ever fires.
    await polls.armedBefore(1, probe)
    closed.abort()
    await assert.rejects(probe, /turn_requires_reconciliation/)
    assert.equal(polls.count, 1)
  })

  test('a detail record whose close fails gives the outcome alone and logs the drop', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurnEnd(path, command, async () => memoryKill, { envelope: claude })
    const { events, value } = await withEvents(() => recovered(path, faulty({ detailClose: true })))
    assert.deepEqual(value, { probe: outcomeAlone, replay: outcomeAlone })
    assert.deepEqual(events, [dropped('unreadable'), dropped('unreadable')])
  })

  test('a detail record is read no further than one byte past its bound', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurn(path, command, async () => 'agent_turn_failed')
    await writeFile(path + '.detail', 'x'.repeat(1024 * 1024))
    let bytesRead = 0
    const counting: JournalFiles = {
      ...fs,
      open: async (file, flags, mode) => {
        const handle = await fs.open(file, flags, mode)
        if (!String(file).endsWith('.detail')) {
          return handle
        }
        return Object.assign(Object.create(handle), {
          read: async (...args: Parameters<typeof handle.read>) => {
            const result = await handle.read(...args)
            bytesRead += result.bytesRead
            return result
          },
          readFile: async () => assert.fail('read the whole record'),
        })
      },
    }
    const { events, value } = await withEvents(() => probed(path, counting))
    assert.deepEqual(value, outcomeAlone)
    assert.deepEqual(events, [dropped('oversized')])
    assert.equal(bytesRead, MAX_JOURNAL_DETAIL_BYTES + 1)
  })

  test('the outcome-only form checks the abort straight after the turn resolves', async (t) => {
    const { path } = await journalRoot(t)
    const abort = new AbortController()
    const execute = () => {
      const resolved = Promise.resolve('done' as const)
      // Lands two microtasks after the turn resolves: after the check that directly follows
      // `await execute()`, so the entry completes, and before any extra continuation.
      void resolved.then(() => undefined).then(() => abort.abort())
      return resolved
    }
    assert.equal(await journalTurn(path, command, execute, abort.signal), 'done')
    assert.equal(abort.signal.aborted, true)
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\ndone\n')
  })

  /**
   * Runs the journal writer fixture (`fixtures/journal-writer.ts`) until it reaches `stop`, then
   * kills it with SIGKILL, as `docker rm -f` stops a tool supervisor whose relay connection closed.
   */
  async function killedAt(path: string, stop: 'outcome' | 'detail' | 'renamed') {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(FIXTURES, 'journal-writer.ts'), path, JSON.stringify(command), stop],
      { stdio: ['ignore', 'pipe', 'inherit'], cwd: PACKAGE_ROOT },
    )
    const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
    try {
      let announced = ''
      for await (const chunk of child.stdout) {
        announced += String(chunk)
        if (announced.includes('\n')) {
          break
        }
      }
      assert.equal(announced, stop + '\n')
      assert.equal(child.kill('SIGKILL'), true, 'the writer was still running at its step')
      // Killed, not exited on its own: only a kill tests the forced teardown.
      assert.deepEqual(await exited, [null, 'SIGKILL'])
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await exited
    }
  }

  test('a guest killed before it renames the record leaves a complete entry without one', async (t) => {
    const { root, path } = await journalRoot(t)
    await killedAt(path, 'detail')
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\nagent_turn_failed\n')
    assert.deepEqual(await entries(root), ['attempt-1'])
    // The outcome is recovered; only the cause is lost.
    assert.deepEqual(await recovered(path), { probe: outcomeAlone, replay: outcomeAlone })
  })

  test('a guest killed after the rename, before the directory sync, leaves its record readable', async (t) => {
    const { root, path } = await journalRoot(t)
    await killedAt(path, 'renamed')
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\nagent_turn_failed\n')
    assert.deepEqual(await entries(root), ['attempt-1', 'attempt-1.detail'])
    // The record's bytes were synced before the rename, so the next peer recovers the cause.
    assert.deepEqual(await recovered(path), { probe: memoryKill, replay: memoryKill })
  })

  test('a guest killed before its outcome line is submitted leaves the entry for reconciliation', async (t) => {
    const { path } = await journalRoot(t)
    await killedAt(path, 'outcome')
    assert.equal(await readFile(path, 'utf8'), commandDigest(command) + '\n')
    await assert.rejects(probedUntilAbandoned(path), /turn_requires_reconciliation/)
    await assert.rejects(replayed(path), /turn_requires_reconciliation/)
  })

  test('a record keeps a field the reader accepts beside one it drops', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurn(path, command, async () => 'agent_turn_failed')
    // Injected: a newer guest's unregistered cause beside a produced provider error.
    const providerError = failedResult.providerError
    await writeFile(
      path + '.detail',
      commandDigest(command) +
        '\n' +
        JSON.stringify({ provider_error: providerError, cause: 'agent_invented_code' }) +
        '\n',
    )
    const { events, value } = await withEvents(() => recovered(path))
    assert.deepEqual(value, { probe: failedResult, replay: failedResult })
    const unregistered = {
      event: 'turn_end_field_dropped',
      hop: 'journal',
      field: 'cause',
      reason: 'unregistered',
    }
    assert.deepEqual(events, [unregistered, unregistered])
  })

  test('a record keeps its cause beside a provider error the reader drops', async (t) => {
    const { path } = await journalRoot(t)
    await journalTurn(path, command, async () => 'agent_turn_failed')
    // Produced on the plain route: a line over the frame limit (child-lifecycle.ts:574). The
    // provider error that isn't an object is injected.
    await writeFile(
      path + '.detail',
      commandDigest(command) +
        '\n' +
        JSON.stringify({ provider_error: 'rate_limit', cause: 'agent_frame_capacity' }) +
        '\n',
    )
    const { events, value } = await withEvents(() => recovered(path))
    const kept = { outcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }
    assert.deepEqual(value, { probe: kept, replay: kept })
    const dropped = {
      event: 'turn_end_field_dropped',
      hop: 'journal',
      field: 'provider_error',
      reason: 'not_an_object',
    }
    assert.deepEqual(events, [dropped, dropped])
  })
})
