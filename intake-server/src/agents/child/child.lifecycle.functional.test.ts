import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe, vi } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { AgentChild, DEFAULT_LIMITS, type ChildLimits, type SendOptions } from './child.ts'
import { INPUT_REFUSED_EXIT_WAIT_MS } from './child-lifecycle.ts'
import type { ChildOutputTap } from '#/agents/raw-output/raw-output.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'

useSystemClock()

describe('agent-child-lifecycle', () => {
  /**
   * How `AgentChild` orders the events of one CLI process group today: exit, close, output, error
   * output, refused writes, cancellation, limits, the memory exit's drain and the reap. Each case
   * drives a real process and witnesses the event it claims: the output tap and the CLI's own Node
   * events record what arrived and in which order, the CLI acts only when the test releases it, and
   * the drain cases run on a mocked clock and mocked timers. Waits use the real clock.
   */

  interface Spawned {
    framing?: 'lines' | 'json'
    limits?: ChildLimits
    /** Out-of-memory kill counts read in turn: at spawn, then at the CLI's exit. */
    counts?: (number | undefined)[]
    signal?: AbortSignal
    /** Where the output tap and the CLI's Node events are recorded, in order. */
    log?: string[]
    /** Runs inside the tap's early-end report, after it is logged. */
    onEndedEarly?: () => void
    /** Runs inside the tap's report of each accepted line, after it is logged. */
    onLine?: (frame: unknown) => void
    /** Runs inside every tap report, after it is logged, with its log entry. */
    onReport?: (entry: string) => void
  }

  function spawned(script: string, options: Spawned = {}) {
    const counts = options.counts
    const child = new AgentChild(
      process.execPath,
      ['-e', script],
      tmpdir(),
      { PATH: process.env.PATH },
      options.signal ?? new AbortController().signal,
      options.framing ?? 'lines',
      options.limits ?? DEFAULT_LIMITS,
      counts && (() => counts.shift()),
      options.log && {
        tap: recordingTap(options.log, options.onEndedEarly, options.onLine, options.onReport),
        providerIsChild: true,
      },
    )
    if (options.log) {
      witnessProcess(child, options.log)
    }
    return child
  }

  /** Records every report of the output tap. */
  function recordingTap(
    log: string[],
    onEndedEarly?: () => void,
    onLine?: (frame: unknown) => void,
    onReport?: (entry: string) => void,
  ): ChildOutputTap {
    const report = (entry: string) => {
      log.push(entry)
      onReport?.(entry)
    }
    return {
      providerStarted: () => report('started'),
      stdoutChunk: (bytes) => report(`stdout ${bytes}`),
      stdoutLine: (_line, frame) => {
        report(`line ${JSON.stringify(frame)}`)
        onLine?.(frame)
      },
      stdoutInvalidLine: () => report('invalid line'),
      stdoutRefused: (_bytes, reason) => report(`refused ${reason}`),
      stdoutPartialLine: () => report('partial line'),
      stdoutDiscarded: (bytes) => report(`discarded ${bytes}`),
      stdoutUnterminated: () => report('unterminated'),
      stderrChunk: (chunk, accepted) => report(`stderr ${chunk.length} ${accepted}`),
      endedEarly: () => {
        report('ended early')
        onEndedEarly?.()
      },
    }
  }

  /**
   * Records the CLI's own Node events beside the tap: each write when it is called (`write call`,
   * synchronously) and when its callback runs, the input's `error` event, `exit` and `close`.
   * Listeners added after `AgentChild`'s run in the same dispatch.
   */
  function witnessProcess(child: AgentChild, log: string[]) {
    const cli = (child as unknown as { child: ChildProcessWithoutNullStreams }).child
    const code = (error: Error | null | undefined) =>
      error ? ((error as NodeJS.ErrnoException).code ?? error.message) : 'ok'
    cli.stdin.on('error', (error) => log.push(`input error ${code(error)}`))
    cli.once('exit', () => log.push('exit'))
    cli.once('close', () => log.push('close'))
    const write = cli.stdin.write.bind(cli.stdin) as (
      chunk: string,
      callback: (error?: Error | null) => void,
    ) => boolean
    ;(cli.stdin as unknown as { write: typeof write }).write = (chunk, callback) => {
      log.push('write call')
      return write(chunk, (error) => {
        log.push(`write ${code(error)}`)
        callback(error)
      })
    }
    return cli
  }

  const writeCalls = (log: string[]) => log.filter((entry) => entry === 'write call').length

  /**
   * Asserts `send` is refused with `code` and that no write is called for it, then or in the next
   * 50 ms, so a write scheduled after the refusal is seen too.
   */
  async function refusedWithoutWrite(send: () => Promise<void>, code: RegExp, log: string[]) {
    const before = writeCalls(log)
    await expect(within(send())).rejects.toThrow(code)
    await delay(50)
    assert.strictEqual(writeCalls(log), before, log.join(', '))
  }

  const inputOf = (child: AgentChild) =>
    (child as unknown as { child: ChildProcessWithoutNullStreams }).child.stdin

  /** Fails a read that takes longer than `ms` of real time, so the test still reaches its cleanup. */
  async function within<T>(read: Promise<T>, ms = 3000): Promise<T> {
    const stop = new AbortController()
    const late = delay(ms, undefined, { signal: stop.signal }).then(() => {
      throw new Error('read_timed_out')
    })
    late.catch(() => undefined)
    try {
      return await Promise.race([read, late])
    } finally {
      stop.abort()
    }
  }

  /**
   * Every frame to the end, or the code the read failed with. A frame beyond `most` fails the read,
   * so a queue that hands back the same frame forever cannot keep the loop from its cleanup.
   */
  async function readAll(child: AgentChild, most: number) {
    const frames: unknown[] = []
    try {
      for (;;) {
        const frame = await within(child.next())
        if (frame === undefined) {
          return { frames, ended: 'end' }
        }
        frames.push(frame)
        if (frames.length > most) {
          return { frames, ended: `more than ${most} frames` }
        }
      }
    } catch (error) {
      return { frames, ended: (error as Error).message }
    }
  }

  async function until(condition: () => boolean, what: string) {
    const deadline = Date.now() + 3000
    while (!condition()) {
      assert.ok(Date.now() < deadline, `${what} never happened`)
      await delay(5)
    }
  }

  /** Whether a promise has settled, without waiting for it. */
  async function settled(promise: Promise<unknown>) {
    let done = false
    promise.then(
      () => (done = true),
      () => (done = true),
    )
    await new Promise((resolve) => setImmediate(resolve))
    return done
  }

  /** Fails unless `promise` is still pending after `ms` of real time. */
  async function stillPending(promise: Promise<unknown>, what: string, ms = 100) {
    let done = false
    promise.then(
      () => (done = true),
      () => (done = true),
    )
    await delay(ms)
    assert.strictEqual(done, false, `${what} settled early`)
  }

  /** A temporary directory for release markers, removed after the test. */
  async function markers(t: TestHooks) {
    const dir = await mkdtemp(join(tmpdir(), 'bench-child-'))
    testCleanup(t).after(() => rm(dir, { recursive: true, force: true }))
    return {
      path: (name: string) => join(dir, name),
      release: (name: string) => writeFile(join(dir, name), ''),
    }
  }

  /** Script that runs `then` once the test creates `marker`. */
  const onRelease = (marker: string, then: string) =>
    `const wait = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(marker)})) { clearInterval(wait); ${then} } }, 5);`

  /**
   * Spawns a descendant in the CLI's group that holds its output and error output, but not its
   * input, open, running `script`.
   */
  const holdingOutput = (script: string) =>
    `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(script)}], { stdio: ['ignore', 'inherit', 'inherit'] });`

  const line = (value: unknown) =>
    `process.stdout.write(${JSON.stringify(JSON.stringify(value) + '\n')});`

  const SMALL: ChildLimits = { frameBytes: 1024, outputBytes: 4096, queuedBytes: 64 * 1024 }

  /**
   * A write in flight when the CLI exits, as Node reports it on macOS and on Linux: the write's
   * callback fails with EPIPE, then the input's `error` event, then the exit.
   */
  function assertRefusedInFlight(log: string[]) {
    const callback = log.indexOf('write EPIPE')
    const event = log.indexOf('input error EPIPE')
    assert.ok(callback !== -1 && callback < event && event < log.indexOf('exit'), log.join(', '))
  }

  /**
   * Sends without waiting until the input is backed up, as a delivery to a stalled CLI would, and
   * fails after 64 sends (4 MiB) if the stream never shows it.
   */
  function sendUntilBackedUp(child: AgentChild, options?: SendOptions) {
    const sends: Promise<void>[] = []
    while (!inputOf(child).writableNeedDrain) {
      assert.ok(sends.length < 64, `the input never backed up after ${sends.length} sends`)
      const send = child.send({ type: 'user', text: 'x'.repeat(64 * 1024) }, options)
      send.catch(() => undefined)
      sends.push(send)
    }
    return sends
  }

  test('a CLI that exits after its last frame is read to the end', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    const child = spawned(
      `${line({ a: 1 })}${line({ b: 2 })} ${onRelease(path('exit'), 'process.exit(0)')}`,
      {
        log,
      },
    )
    try {
      // Both frames are queued and unread, and the CLI holds its exit until released.
      await until(() => log.includes('line {"b":2}'), 'the last frame')
      assert.ok(!log.includes('exit'), log.join(', '))
      await release('exit')
      await until(() => log.includes('close'), 'the close')
      assert.deepEqual(await readAll(child, 2), { frames: [{ a: 1 }, { b: 2 }], ended: 'end' })
    } finally {
      await child.close()
    }
  })

  test('output that arrives after the CLI exited cleanly is still read', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    const child = spawned(
      `${holdingOutput(onRelease(path('late'), line({ late: true })))} process.exit(0)`,
      { log },
    )
    try {
      await until(() => log.includes('exit'), 'the exit')
      // Released only now, so the frame can arrive only after the exit.
      await release('late')
      assert.deepEqual(await readAll(child, 1), { frames: [{ late: true }], ended: 'end' })
      assert.ok(log.indexOf('line {"late":true}') > log.indexOf('exit'), log.join(', '))
      assert.strictEqual(child.killedForMemory, false)
    } finally {
      await child.close()
    }
  })

  /**
   * Spawns a CLI that writes each of `chunks` once the test creates its marker (the first at once),
   * then exits, while a descendant holds the output open until the test creates `close`.
   */
  function chunked(
    chunks: (string | number[])[],
    path: (name: string) => string,
    options: Spawned & { log: string[] },
  ) {
    const writes = chunks.map((chunk) =>
      typeof chunk === 'string'
        ? `process.stdout.write(${JSON.stringify(chunk)});`
        : `process.stdout.write(Buffer.from(${JSON.stringify(chunk)}));`,
    )
    let script = `${writes.at(-1)} process.exit(0)`
    for (let n = chunks.length - 2; n >= 0; n -= 1) {
      script = `${writes[n]} ${onRelease(path(`chunk-${n + 1}`), script)}`
    }
    return spawned(
      `${holdingOutput(onRelease(path('close'), 'process.exit(0)'))} ${script}`,
      options,
    )
  }

  /**
   * Once `bytes` of output and the CLI's exit are witnessed, asserts `read` (a new read by default)
   * is still pending while the output is held open, then releases the close and returns its outcome.
   */
  async function finalAtClose(
    child: AgentChild,
    log: string[],
    bytes: number,
    release: (name: string) => Promise<void>,
    read?: Promise<unknown>,
  ) {
    const received = () =>
      log
        .filter((entry) => entry.startsWith('stdout '))
        .reduce((sum, entry) => sum + Number(entry.split(' ')[1]), 0)
    await until(() => received() === bytes && log.includes('exit'), `${bytes} bytes and the exit`)
    const pending = read ?? child.next()
    pending.catch(() => undefined)
    await stillPending(pending, 'a read before the close')
    assert.ok(!log.includes('close'), log.join(', '))
    await release('close')
    await until(() => log.includes('close'), 'the close')
    return within(pending).then(
      (frame) => ({ frame }),
      (error: Error) => ({ error: error.message }),
    )
  }

  test('an unterminated last line is a truncated frame, at close', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    const child = chunked(['{"a":1}'], path, { log })
    try {
      assert.deepEqual(await finalAtClose(child, log, 7, release), {
        error: 'agent_truncated_frame',
      })
    } finally {
      await child.close()
    }
  })

  test('json framing parses the trailing body at close, and refuses one that is not UTF-8', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    // The whole body arrives in two chunks and the CLI exits, while a descendant holds the output.
    const body = chunked(['{"logged', 'In":true}'], path, { framing: 'json', log })
    try {
      await until(() => log.includes('stdout 8'), 'the first chunk')
      const first = body.next()
      first.catch(() => undefined)
      // A prefix that does not parse yet is not a failure.
      await stillPending(first, 'a read of half the body')
      await release('chunk-1')
      assert.deepEqual(await finalAtClose(body, log, 17, release, first), {
        frame: { loggedIn: true },
      })
      assert.strictEqual(await within(body.next()), undefined)
    } finally {
      await body.close()
    }
    // A JSON string whose byte is not UTF-8 (`22 ff 22`), which a decoder that replaced it would
    // accept, beside the control: a JSON string of valid UTF-8 beyond ASCII (`22 c3 a9 22`).
    const bodies: [string, number[], { frame: unknown } | { error: string }][] = [
      ['valid', [0x22, 0xc3, 0xa9, 0x22], { frame: '\u00e9' }],
      ['invalid', [0x22, 0xff, 0x22], { error: 'agent_protocol_invalid' }],
    ]
    for (const [name, bytes, outcome] of bodies) {
      const bodyLog: string[] = []
      const marker = (suffix: string) => `${name}-${suffix}`
      const child = chunked([bytes], (suffix) => path(marker(suffix)), {
        framing: 'json',
        log: bodyLog,
      })
      try {
        assert.deepEqual(
          await finalAtClose(child, bodyLog, bytes.length, (suffix) => release(marker(suffix))),
          outcome,
          name,
        )
      } finally {
        await child.close()
      }
    }
  })

  test('each output limit refuses the turn with its own code', async () => {
    // A queue smaller than the turn's output, so unread frames reach it first.
    const queueFirst: ChildLimits = { frameBytes: 1024, outputBytes: 64 * 1024, queuedBytes: 2048 }
    const lines = `for (let n = 0; n < 10; n++) process.stdout.write(JSON.stringify({ d: 'x'.repeat(600) }) + '\\n'); setInterval(() => {}, 1000)`
    // Each case: the CLI's script, the limits, the code, the refusal the tap reports, and a line the
    // tap must report accepted before it, as a control.
    const cases: [string, ChildLimits, string, string | undefined, string?][] = [
      // More than the turn's output in all, in lines each within the frame limit.
      [lines, SMALL, 'agent_output_capacity', 'refused output limit'],
      // Unread frames beyond the queue, within the turn's output.
      [lines, queueFirst, 'agent_output_capacity', 'refused queue limit'],
      // A line over the frame limit, terminated and not.
      [
        `process.stdout.write('"' + 'x'.repeat(2000) + '"\\n')`,
        SMALL,
        'agent_frame_capacity',
        'refused frame limit',
      ],
      [
        `process.stdout.write('x'.repeat(2000))`,
        SMALL,
        'agent_frame_capacity',
        'refused frame limit',
      ],
      // A terminated line over the frame limit that is not UTF-8 either: the frame limit is checked
      // first, after an accepted line as the control.
      [
        `process.stdout.write(Buffer.concat([Buffer.from('{"a":1}\\n'), Buffer.alloc(2000, 0xff), Buffer.from('\\n')])); setInterval(() => {}, 1000)`,
        SMALL,
        'agent_frame_capacity',
        'refused frame limit',
        'line {"a":1}',
      ],
      // A JSON string whose byte is not UTF-8 (`22 ff 22`), which a decoder that replaced it would
      // accept, after a JSON string of valid UTF-8 beyond ASCII (`22 c3 a9 22`); and a line that is
      // not JSON.
      [
        `process.stdout.write(Buffer.from([0x22, 0xc3, 0xa9, 0x22, 0x0a, 0x22, 0xff, 0x22, 0x0a])); setInterval(() => {}, 1000)`,
        SMALL,
        'agent_protocol_invalid',
        'invalid line',
        'line "\u00e9"',
      ],
      [`process.stdout.write('not json\\n')`, SMALL, 'agent_protocol_invalid', 'invalid line'],
      // Error output beyond its 128 KiB.
      [
        `process.stderr.write('e'.repeat(129 * 1024)); setInterval(() => {}, 1000)`,
        SMALL,
        'agent_output_capacity',
        undefined,
      ],
    ]
    for (const [script, limits, code, refusal, accepted] of cases) {
      const log: string[] = []
      const child = spawned(script, { limits, log })
      try {
        // Nothing is read until the refusal, so the queue holds every frame.
        await until(() => log.includes('ended early'), `the refusal of ${script}`)
        const { ended } = await readAll(child, 10)
        assert.strictEqual(ended, code, script)
        if (refusal) {
          assert.ok(log.includes(refusal), `${script}: ${log.join(', ')}`)
        }
        if (accepted) {
          const control = log.indexOf(accepted)
          assert.ok(control !== -1 && control < log.indexOf(refusal ?? ''), log.join(', '))
        }
      } finally {
        await child.close()
      }
    }
  })

  test('a CLI that cannot be spawned fails the turn as unavailable', async () => {
    const child = new AgentChild(
      join(tmpdir(), 'bench-no-such-cli'),
      [],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
    )
    try {
      assert.deepEqual(await readAll(child, 0), { frames: [], ended: 'agent_process_unavailable' })
      await expect(child.send({ type: 'user' })).rejects.toThrow(/agent_process_unavailable/)
    } finally {
      await child.close()
    }
  })

  test('a turn cancelled before the CLI starts never spawns it', async (t) => {
    // Counts calls of the spawn boundary `AgentChild` imports.
    const childProcess = createRequire(import.meta.url)('node:child_process') as {
      spawn: (...args: unknown[]) => unknown
    }
    const spawn = vi.spyOn(childProcess, 'spawn')
    syncBuiltinESMExports()
    testCleanup(t).after(() => {
      vi.restoreAllMocks()
      syncBuiltinESMExports()
    })
    const controller = new AbortController()
    controller.abort()
    expect(() => spawned('', { signal: controller.signal })).toThrow(
      expect.objectContaining({ name: 'AbortError' }),
    )
    assert.strictEqual(spawn.mock.calls.length, 0)
    // The control: the same turn not cancelled reaches the boundary once.
    const started = spawned('')
    await started.close()
    assert.strictEqual(spawn.mock.calls.length, 1)
  })

  test('a turn cancelled before any output stays cancelled, and output after it is discarded', async (t) => {
    const { path } = await markers(t)
    const controller = new AbortController()
    const log: string[] = []
    // The app's SIGTERM is what makes the CLI print; it says so on disk once it listens for it.
    const child = spawned(
      `process.on('SIGTERM', () => { ${line({ late: true })} process.exit(0) }); require('node:fs').writeFileSync(${JSON.stringify(path('listening'))}, ''); setInterval(() => {}, 1000)`,
      { signal: controller.signal, log },
    )
    try {
      await until(() => existsSync(path('listening')), 'the SIGTERM listener')
      controller.abort()
      await until(() => log.some((entry) => entry.startsWith('discarded')), 'the late output')
      assert.deepEqual(await readAll(child, 0), { frames: [], ended: 'agent_cancelled' })
    } finally {
      await child.close()
    }
  })

  test('a cancelled group that ignores SIGTERM loses its queued output and is killed by the escalation', async () => {
    const controller = new AbortController()
    const log: string[] = []
    const child = spawned(
      `process.on('SIGTERM', () => {}); ${line({ ready: true })} ${line({ queued: true })} setInterval(() => {}, 1000)`,
      { signal: controller.signal, counts: [0, 1], log },
    )
    const kill = process.kill.bind(process)
    const groupKills: string[] = []
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid < 0 && signal) {
        groupKills.push(String(signal))
      }
      return kill(pid, signal)
    })
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      await until(() => log.includes('line {"queued":true}'), 'the queued frame')
      controller.abort()
      // No close: the 250 ms escalation after the failure kills the group on its own.
      await until(() => log.includes('exit'), 'the escalation kill')
      assert.deepEqual(groupKills, ['SIGTERM', 'SIGKILL'])
      assert.strictEqual(child.killedForMemory, false)
      await expect(within(child.next())).rejects.toThrow(/agent_cancelled/)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })

  test('a cancelled group that ignores SIGTERM gets 250 ms before the escalation kills it', async () => {
    const controller = new AbortController()
    const log: string[] = []
    const child = spawned(
      `process.on('SIGTERM', () => {}); ${line({ ready: true })} setInterval(() => {}, 1000)`,
      { signal: controller.signal, log },
    )
    const kill = process.kill.bind(process)
    const groupKills: string[] = []
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid < 0 && signal) {
        groupKills.push(String(signal))
      }
      return kill(pid, signal)
    })
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      // The escalation timer runs only when ticked; no close() runs its own kills meanwhile.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      controller.abort()
      assert.deepEqual(groupKills, ['SIGTERM'])
      vi.advanceTimersByTime(249)
      assert.deepEqual(groupKills, ['SIGTERM'], 'killed before 250 ms')
      vi.advanceTimersByTime(1)
      assert.deepEqual(groupKills, ['SIGTERM', 'SIGKILL'])
      vi.advanceTimersByTime(1000)
      assert.deepEqual(groupKills, ['SIGTERM', 'SIGKILL'], 'killed more than once')
      vi.useRealTimers()
      await until(() => log.includes('exit'), 'the escalation kill')
      await expect(within(child.next())).rejects.toThrow(/agent_cancelled/)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      await child.close()
    }
  })

  test('each line of a chunk is recorded and queued before the next is looked at', async () => {
    // Two lines and a malformed one in one write; the tap reads from inside the second line's report.
    const log: string[] = []
    let inner: Promise<unknown> | undefined
    const child: AgentChild = spawned(
      `process.stdout.write('{"a":1}\\n{"b":2}\\nnope\\n'); setInterval(() => {}, 1000)`,
      {
        log,
        onLine: (frame) => {
          if (JSON.stringify(frame) === '{"b":2}') {
            inner = child.next()
          }
        },
      },
    )
    try {
      await until(() => log.includes('ended early'), 'the refusal')
      assert.deepEqual(log.slice(1, 6), [
        'stdout 21',
        'line {"a":1}',
        'line {"b":2}',
        'invalid line',
        'ended early',
      ])
      // The first frame was queued, and the turn not yet failed, when the second line was recorded.
      assert.deepEqual(await within(inner!), { a: 1 })
      await expect(within(child.next())).rejects.toThrow(/agent_protocol_invalid/)
    } finally {
      await child.close()
    }
  })

  test('a 60,000-byte chunk of short lines at the production limits is read whole', async () => {
    // One write of 20,000 lines, each inside every production limit, arrives as one or a few chunks.
    const log: string[] = []
    const chunks: number[] = []
    const child = spawned(
      `require('node:fs').writeSync(1, '{}\\n'.repeat(20000)); process.exit(0)`,
      {
        log,
        onReport: (entry) => entry.startsWith('stdout ') && chunks.push(Number(entry.slice(7))),
      },
    )
    try {
      const { frames, ended } = await readAll(child, 20_000)
      assert.strictEqual(ended, 'end')
      assert.strictEqual(frames.length, 20_000)
      assert.strictEqual(log.filter((entry) => entry === 'line {}').length, 20_000)
      // At least one chunk carried thousands of lines, as a pipe delivers a single write.
      assert.ok(Math.max(...chunks) >= 16 * 1024, `chunks: ${chunks.join(', ')}`)
    } finally {
      await child.close()
    }
  })

  /**
   * A tap that cancels the turn from inside a report sees the turn as it was before that report's
   * event changed anything, and the rest of the event runs on.
   */
  describe('a cancellation from inside a report is applied where the report was made', () => {
    const twoLines = `process.stdout.write('{"a":1}\\n{"b":2}\\n'); setInterval(() => {}, 1000)`
    const cases: {
      name: string
      script: string
      limits?: ChildLimits
      cancelAt: (entry: string, seen: number) => boolean
      until: string
      /** What the log starts with. */
      log: string[]
      /** An entry that must never be logged. */
      absent?: string
      code: RegExp
    }[] = [
      {
        // The chunk is not buffered yet, so nothing is partial, and its lines are still taken.
        name: 'the chunk report',
        script: twoLines,
        cancelAt: (entry) => entry === 'stdout 16',
        until: 'line {"b":2}',
        log: ['started', 'stdout 16', 'ended early', 'line {"a":1}', 'line {"b":2}'],
        code: /agent_cancelled/,
      },
      {
        // The refusal has not failed the turn yet, so the cancellation is the failure.
        name: "the output limit's refusal",
        script: twoLines,
        limits: { ...SMALL, outputBytes: 8 },
        cancelAt: (entry) => entry === 'refused output limit',
        until: 'ended early',
        log: ['started', 'stdout 16', 'refused output limit', 'ended early', 'ended early'],
        code: /agent_cancelled/,
      },
      {
        // The second line is still buffered, so it is the partial line, and it is not taken.
        name: "the first line's report",
        script: twoLines,
        cancelAt: (entry) => entry === 'line {"a":1}',
        until: 'ended early',
        log: ['started', 'stdout 16', 'line {"a":1}', 'partial line', 'ended early'],
        absent: 'line {"b":2}',
        code: /agent_cancelled/,
      },
      {
        // The invalid line's failure has not been stored when its early end is reported.
        name: "a refusal's early-end report",
        script: `process.stdout.write('nope\\n'); setInterval(() => {}, 1000)`,
        cancelAt: (entry, seen) => entry === 'ended early' && seen === 1,
        until: 'ended early',
        log: ['started', 'stdout 5', 'invalid line', 'ended early', 'ended early'],
        code: /agent_cancelled/,
      },
      {
        // Error output over its limit is reported before the turn fails for it.
        name: 'the refused error output',
        script: `require('node:fs').writeSync(2, Buffer.alloc(129 * 1024)); setInterval(() => {}, 1000)`,
        cancelAt: (entry) => /^stderr \d+ false$/.test(entry),
        until: 'ended early',
        log: [],
        code: /agent_cancelled/,
      },
    ]
    for (const each of cases) {
      test(each.name, async () => {
        const controller = new AbortController()
        const log: string[] = []
        let seen = 0
        const child = spawned(each.script, {
          log,
          limits: each.limits,
          signal: controller.signal,
          onReport: (entry) => {
            if (entry === 'ended early') {
              seen += 1
            }
            if (each.cancelAt(entry, seen)) {
              controller.abort()
            }
          },
        })
        try {
          await until(() => log.includes(each.until), each.until)
          await delay(20)
          // The stopped CLI's own exit reports another early end after these.
          assert.deepEqual(log.slice(0, each.log.length), each.log)
          assert.ok(!each.absent || !log.includes(each.absent), log.join(', '))
          await expect(within(child.next())).rejects.toThrow(each.code)
        } finally {
          await child.close()
        }
      })
    }
  })

  test('a close from inside the report of an unterminated last line records the early end', async () => {
    // The output counts as open until the report has run, so the close stops a child still writing.
    const log: string[] = []
    let child: AgentChild | undefined
    let closing: Promise<void> | undefined
    child = spawned(`process.stdout.write('{"a":'); process.exit(0)`, {
      log,
      onReport: (entry) => {
        if (entry === 'unterminated') {
          closing = child!.close()
        }
      },
    })
    try {
      await until(() => log.includes('unterminated'), 'the unterminated line')
      await closing
      assert.deepEqual(
        log.filter((entry) => entry !== 'exit' && entry !== 'close'),
        ['started', 'stdout 5', 'unterminated', 'ended early'],
      )
    } finally {
      await child.close()
    }
  })

  test('a cancellation after the output has closed is ignored, and the queued frames are still read', async (t) => {
    const { path, release } = await markers(t)
    const controller = new AbortController()
    const log: string[] = []
    const child = spawned(
      `${line({ a: 1 })}${line({ b: 2 })} ${onRelease(path('exit'), 'process.exit(0)')}`,
      { signal: controller.signal, log },
    )
    const kill = process.kill.bind(process)
    const groupSignals: string[] = []
    try {
      // Both frames are queued and unread, then the output closes, and only then the turn is cancelled.
      await until(() => log.includes('line {"b":2}'), 'the last frame')
      await release('exit')
      await until(() => log.includes('close'), 'the close')
      vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
        if (pid < 0 && signal) {
          groupSignals.push(String(signal))
        }
        return kill(pid, signal)
      })
      const before = log.length
      controller.abort()
      // A cancellation that took would report the early end to the tap and stop the group at once,
      // as "a turn cancelled before any output" and the escalation case show; neither happens.
      assert.deepEqual(log.slice(before), [])
      assert.deepEqual(groupSignals, [])
      vi.restoreAllMocks()
      assert.deepEqual(await readAll(child, 2), { frames: [{ a: 1 }, { b: 2 }], ended: 'end' })
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })

  test('a CLI that exits non-zero fails after its output: queued frames are dropped, and a malformed body is still invalid', async (t) => {
    const { path, release } = await markers(t)
    // With `json` framing the body is parsed at the close, as for the Claude subscription check,
    // before the exit code is classified. A clean exit is the control for each output.
    const outputs = [
      {
        name: 'line',
        framing: 'lines',
        script: line({ a: 1 }),
        witness: 'line {"a":1}',
        clean: { frames: [{ a: 1 }], ended: 'end' },
        failed: { frames: [], ended: 'agent_process_failed' },
      },
      {
        name: 'unterminated line',
        framing: 'lines',
        script: `process.stdout.write('{"a":1}');`,
        witness: 'stdout 7',
        clean: { frames: [], ended: 'agent_truncated_frame' },
        failed: { frames: [], ended: 'agent_process_failed' },
      },
      {
        name: 'json body',
        framing: 'json',
        script: `process.stdout.write('{"loggedIn":true}');`,
        witness: 'stdout 17',
        clean: { frames: [{ loggedIn: true }], ended: 'end' },
        failed: { frames: [], ended: 'agent_process_failed' },
      },
      {
        name: 'malformed json body',
        framing: 'json',
        script: `process.stdout.write('{"loggedIn":');`,
        witness: 'stdout 12',
        clean: { frames: [], ended: 'agent_protocol_invalid' },
        failed: { frames: [], ended: 'agent_protocol_invalid' },
      },
    ] as const
    for (const output of outputs) {
      for (const code of [1, 0]) {
        const marker = `${output.name.replaceAll(' ', '-')}-${code}-exit`
        const log: string[] = []
        const child = spawned(
          `${output.script} ${onRelease(path(marker), `process.exit(${code})`)}`,
          {
            framing: output.framing,
            counts: [0, 0],
            log,
          },
        )
        try {
          await until(() => log.includes(output.witness), `the ${output.name}`)
          assert.ok(!log.includes('exit'), log.join(', '))
          await release(marker)
          await until(() => log.includes('close'), 'the close')
          assert.deepEqual<{ frames: readonly unknown[]; ended: string }>(
            await readAll(child, 1),
            code === 0 ? output.clean : output.failed,
            `${output.name}, exit ${code}`,
          )
          assert.strictEqual(child.killedForMemory, false)
        } finally {
          await child.close()
        }
      }
    }
  })

  /** Whether any process of the group led by `pid` is still there. */
  function groupThere(pid: number) {
    try {
      process.kill(-pid, 0)
      return true
    } catch {
      return false
    }
  }

  /**
   * A CLI that leaves a descendant in its group holding none of its streams and ignoring SIGTERM.
   * The CLI exits once the descendant listens for SIGTERM, so Node's `close` arrives with the group
   * still there. Returns once that close is witnessed.
   */
  async function closedWithGroupLeft(t: TestHooks) {
    const { path } = await markers(t)
    const log: string[] = []
    const descendant = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(path('listening'))}, ''); setInterval(() => {}, 1000)`
    const child = spawned(
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'ignore' }); ${onRelease(path('listening'), 'process.exit(0)')}`,
      { log },
    )
    const pid = (child as unknown as { child: ChildProcessWithoutNullStreams }).child.pid!
    await until(() => log.includes('close'), 'the close')
    assert.ok(groupThere(pid), 'the group was gone at the close')
    return { child, pid }
  }

  test('after the streams close, the reap sends SIGKILL every tick until the group is gone', async (t) => {
    const { child, pid } = await closedWithGroupLeft(t)
    try {
      // The first three kills do not take, as when the group has not yet gone.
      const kill = process.kill.bind(process)
      let groupKills = 0
      vi.spyOn(process, 'kill').mockImplementation((target: number, signal?: string | number) => {
        if (target < 0 && signal === 'SIGKILL') {
          groupKills += 1
          if (groupKills <= 3) {
            return true
          }
        }
        return kill(target, signal)
      })
      const started = Date.now()
      await within(child.close(), 5000)
      assert.ok(groupKills >= 4, `${groupKills} kills`)
      assert.ok(Date.now() - started < 2000)
      assert.strictEqual(groupThere(pid), false)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })

  test('a group still there at the reap deadline after the streams close is reported pending, and reaped by a later close', async (t) => {
    const { child, pid } = await closedWithGroupLeft(t)
    try {
      // No kill reaches the group, and it still answers as there, through the deadline.
      const kill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation((target: number, signal?: string | number) =>
        target < 0 ? true : kill(target, signal),
      )
      const started = Date.now()
      await expect(within(child.close(), 5000)).rejects.toThrow(ResearchReapPendingError)
      assert.ok(Date.now() - started >= 2000, `${Date.now() - started} ms`)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
    assert.strictEqual(groupThere(pid), false)
  })

  test('a send after the output has closed, and after close, is refused without a write', async () => {
    const log: string[] = []
    const child = spawned(line({ a: 1 }), { log })
    try {
      assert.deepEqual(await readAll(child, 1), { frames: [{ a: 1 }], ended: 'end' })
      assert.ok(log.includes('close'), log.join(', '))
      await refusedWithoutWrite(() => child.send({ type: 'user' }), /agent_input_closed/, log)
    } finally {
      await child.close()
    }
    await refusedWithoutWrite(() => child.send({ type: 'user' }), /agent_input_closed/, log)
    assert.strictEqual(writeCalls(log), 0, log.join(', '))
  })

  // A refused write, by default and when it waits for the CLI's exit, which only the Claude
  // adapter's operator messages do. In each, writes are in flight when the CLI exits: each fails in
  // its callback and on the input's `error` event.

  const AWAIT_EXIT: SendOptions = { onRefusal: 'awaitExit' }

  for (const [name, code, ended] of [
    ['exits cleanly', 0, 'end'],
    ['fails', 1, 'agent_process_failed'],
  ] as const) {
    test(`a write that waits, refused by a CLI that ${name}, keeps the output and the exit decides`, async (t) => {
      const { path, release } = await markers(t)
      const log: string[] = []
      const child = spawned(
        `${line({ type: 'result' })} ${onRelease(path('exit'), `process.exit(${code})`)}`,
        { log },
      )
      try {
        await until(() => log.includes('line {"type":"result"}'), 'the result')
        const sends = sendUntilBackedUp(child, AWAIT_EXIT)
        await release('exit')
        const outcomes = await within(Promise.allSettled(sends))
        assert.ok(outcomes.some((outcome) => outcome.status === 'rejected'))
        // The refusal is latched before the write settles, so nothing more is written. A failed
        // exit already seen is the code the send is refused with.
        const refused =
          code === 0 ? /agent_input_closed/ : /agent_input_closed|agent_process_failed/
        await refusedWithoutWrite(() => child.send({}, AWAIT_EXIT), refused, log)
        await until(() => log.includes('close'), 'the close')
        assertRefusedInFlight(log)
        // A failed exit is known before the read, and a failure is read first, as with no write.
        const frames = code === 0 ? [{ type: 'result' }] : []
        assert.deepEqual(await readAll(child, 1), { frames, ended })
      } finally {
        await child.close()
      }
    })
  }

  test('a write that waits, refused by a CLI that keeps running, fails the turn once the wait passes', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    // Closing descriptor 0 makes the next write fail while the CLI runs on.
    const child = spawned(
      `${onRelease(path('refuse'), `require('node:fs').closeSync(0); ${line({ refusing: true })} setInterval(() => {}, 1000)`)}`,
      { log },
    )
    try {
      await release('refuse')
      assert.deepEqual(await within(child.next()), { refusing: true })
      const read = child.next()
      read.catch(() => undefined)
      const started = performance.now()
      await expect(within(child.send({}, AWAIT_EXIT))).rejects.toThrow(/agent_input_closed/)
      assert.strictEqual(child.failure, undefined)
      await stillPending(read, 'the read', INPUT_REFUSED_EXIT_WAIT_MS / 2)
      await expect(within(read)).rejects.toThrow(/agent_input_closed/)
      assert.ok(performance.now() - started >= INPUT_REFUSED_EXIT_WAIT_MS)
      await until(() => log.includes('exit'), 'the stop')
    } finally {
      await child.close()
    }
  })

  test('an input error with no write in flight still fails the turn', async () => {
    const child = spawned('setInterval(() => {}, 1000)')
    try {
      inputOf(child).destroy(new Error('input lost'))
      await expect(within(child.next())).rejects.toThrow(/agent_input_closed/)
    } finally {
      await child.close()
    }
  })

  test('by default a write refused by a CLI that exits cleanly after its result discards the result', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    // The CLI never reads its input, so the writes back up until its exit refuses them.
    const child = spawned(
      `${line({ type: 'result' })} ${onRelease(path('exit'), 'process.exit(0)')}`,
      {
        log,
      },
    )
    try {
      await until(() => log.includes('line {"type":"result"}'), 'the result')
      const sends = sendUntilBackedUp(child)
      await release('exit')
      const outcomes = await within(Promise.allSettled(sends))
      assert.ok(
        outcomes.some((outcome) => outcome.status === 'rejected'),
        'a write was refused',
      )
      await until(() => log.includes('close'), 'the close')
      assertRefusedInFlight(log)
      assert.deepEqual(await readAll(child, 0), { frames: [], ended: 'agent_input_closed' })
    } finally {
      await child.close()
    }
    await expect(child.next()).rejects.toThrow(/agent_input_closed/)
  })

  test('by default a write refused by a CLI that fails keeps the closed input, not the process failure', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    const child = spawned(
      `${line({ ready: true })} ${onRelease(path('exit'), 'process.exit(1)')}`,
      {
        counts: [0, 0],
        log,
      },
    )
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      const sends = sendUntilBackedUp(child)
      await release('exit')
      const outcomes = await within(Promise.allSettled(sends))
      assert.ok(
        outcomes.some((outcome) => outcome.status === 'rejected'),
        'a write was refused',
      )
      await until(() => log.includes('close'), 'the close')
      assertRefusedInFlight(log)
    } finally {
      await child.close()
    }
    assert.strictEqual(child.killedForMemory, false)
    await expect(child.next()).rejects.toThrow(/agent_input_closed/)
  })

  test('a write refused by a CLI the kernel then kills for memory reports the memory exit at close', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    // A descendant holds the output, but not the input, open until released, so the close waits.
    // The refusal stops the group; those kills are held back so only the release ends it.
    const kill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) =>
      pid < 0 && signal ? true : kill(pid, signal),
    )
    const child = spawned(
      `${holdingOutput(onRelease(path('close'), 'process.exit(0)'))} ${line({ ready: true })} ${onRelease(path('kill'), "process.kill(process.pid, 'SIGKILL')")}`,
      { counts: [0, 1], log },
    )
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      const sends = sendUntilBackedUp(child)
      await release('kill')
      const outcomes = await within(Promise.allSettled(sends))
      assert.ok(
        outcomes.some((outcome) => outcome.status === 'rejected'),
        'a write was refused',
      )
      await until(() => log.includes('exit'), 'the exit')
      assertRefusedInFlight(log)
      assert.strictEqual(child.killedForMemory, true)
      // Between the exit and the held close the refusal stands.
      await expect(within(child.next())).rejects.toThrow(/agent_input_closed/)
      assert.ok(!log.includes('close'), log.join(', '))
      await release('close')
      await until(() => log.includes('close'), 'the close')
      await expect(within(child.next())).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })

  for (const options of [undefined, AWAIT_EXIT]) {
    test(`a send${options ? ' that waits' : ''} once the CLI has exited fails only in its callback and does not fail the turn`, async (t) => {
      const { path, release } = await markers(t)
      const log: string[] = []
      // Node destroys the input at the exit; the output stays open, held by a descendant.
      const child = spawned(
        `${holdingOutput(onRelease(path('late'), line({ late: true })))} ${line({ type: 'result' })} process.exit(0)`,
        { log },
      )
      try {
        await until(() => log.includes('exit'), 'the exit')
        await expect(within(child.send({ type: 'user' }, options))).rejects.toThrow(
          /agent_input_closed/,
        )
        // The contrast to the refusals without a write: here the write is called, then refused.
        const call = log.indexOf('write call')
        assert.ok(call !== -1 && call < log.indexOf('write ERR_STREAM_DESTROYED'), log.join(', '))
        await release('late')
        assert.deepEqual(await readAll(child, 2), {
          frames: [{ type: 'result' }, { late: true }],
          ended: 'end',
        })
        // By the close every event has arrived: the input never reported an error.
        assert.ok(log.includes('close'), log.join(', '))
        assert.ok(!log.some((entry) => entry.startsWith('input error')), log.join(', '))
      } finally {
        await child.close()
      }
    })
  }

  /**
   * A CLI that writes `frames`, then kills itself as the kernel would for memory when the test
   * creates `kill`. Its descendant ignores SIGTERM, holds the output open and runs `late` once the
   * test creates `late`.
   */
  function killedForMemory(
    frames: unknown[],
    marker: (name: string) => string,
    log: string[],
    late = '',
    signal?: AbortSignal,
  ) {
    const descendant = `process.on('SIGTERM', () => {}); ${onRelease(marker('late'), late)} setInterval(() => {}, 1000)`
    return spawned(
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'inherit' }); ${frames.map(line).join(' ')} ${onRelease(marker('kill'), "process.kill(process.pid, 'SIGKILL')")}`,
      { counts: [0, 1], limits: SMALL, log, signal },
    )
  }

  /**
   * Runs the drain cases on a clock the test sets and mocked timers, so the 200 ms drain timer runs
   * only when the test ticks it. Returns the clock's setter.
   */
  function drainClock() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let now = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    return {
      get now() {
        return now
      },
      set: (value: number) => {
        now = value
      },
    }
  }

  /** Writes the frames, then the memory kill, and waits for both to arrive. */
  async function killWithFrames(
    child: AgentChild,
    log: string[],
    frames: number,
    release: (name: string) => Promise<void>,
  ) {
    await until(
      () => log.filter((entry) => entry.startsWith('line')).length === frames,
      'the frames',
    )
    await release('kill')
    await until(() => child.killedForMemory, 'the memory exit')
  }

  test('queued frames are read after the drain deadline has passed by the clock, then the memory exit', async (t) => {
    const { path, release } = await markers(t)
    const clock = drainClock()
    const log: string[] = []
    const child = killedForMemory([{ ready: true }, { last: true }], path, log)
    try {
      await killWithFrames(child, log, 2, release)
      // Past the deadline by the clock; the drain timer has not run.
      clock.set(clock.now + 1000)
      assert.deepEqual(await within(child.next()), { ready: true })
      assert.deepEqual(await within(child.next()), { last: true })
      await expect(within(child.next(), 500)).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      await child.close()
    }
  })

  test('output past the drain deadline is discarded before the timer runs', async (t) => {
    const { path, release } = await markers(t)
    const clock = drainClock()
    const log: string[] = []
    // Malformed output, which would fail the turn if it were read.
    const child = killedForMemory(
      [{ ready: true }],
      path,
      log,
      `process.stdout.write('not json\\n');`,
    )
    try {
      await killWithFrames(child, log, 1, release)
      clock.set(clock.now + 1000)
      await release('late')
      await until(() => log.includes('discarded 9'), 'the late output')
      assert.deepEqual(await within(child.next()), { ready: true })
      await expect(within(child.next(), 500)).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      await child.close()
    }
  })

  test('error output past the drain deadline is discarded before the timer runs', async (t) => {
    const { path, release } = await markers(t)
    const clock = drainClock()
    const log: string[] = []
    // Error output beyond its limit, which would fail the turn if it were counted.
    const bytes = 256 * 1024
    const child = killedForMemory(
      [{ ready: true }],
      path,
      log,
      `process.stderr.write('e'.repeat(${bytes}));`,
    )
    const refused = () =>
      log
        .filter((entry) => entry.startsWith('stderr ') && entry.endsWith(' false'))
        .reduce((sum, entry) => sum + Number(entry.split(' ')[1]), 0)
    try {
      await killWithFrames(child, log, 1, release)
      clock.set(clock.now + 1000)
      await release('late')
      await until(() => refused() === bytes, 'the late error output')
      assert.deepEqual(await within(child.next()), { ready: true })
      await expect(within(child.next(), 500)).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      await child.close()
    }
  })

  test('close before or after the drain deadline still reads the queued frames, then the memory exit', async (t) => {
    const { path, release } = await markers(t)
    for (const afterDeadline of [false, true]) {
      const clock = drainClock()
      const log: string[] = []
      const marker = (name: string) => path(`${afterDeadline}-${name}`)
      const child = killedForMemory(
        [{ ready: true }, { last: true }],
        marker,
        log,
        'process.exit(0);',
      )
      try {
        await killWithFrames(child, log, 2, (name) => release(`${afterDeadline}-${name}`))
        // The clock stands at the exit, short of the deadline, unless moved past it.
        if (afterDeadline) {
          clock.set(clock.now + 1000)
        }
        let closed = false
        const closing = child.close().finally(() => (closed = true))
        await release(`${afterDeadline}-late`)
        // The descendant can close its pipes before it is reaped, so the reap may take several ticks.
        await until(() => {
          vi.advanceTimersByTime(20)
          return closed
        }, 'the reap')
        await closing
        assert.deepEqual(await readAll(child, 2), {
          frames: [{ ready: true }, { last: true }],
          ended: 'agent_memory_exhausted',
        })
      } finally {
        vi.restoreAllMocks()
        vi.useRealTimers()
        await child.close()
      }
    }
  })

  test('a drain timer that fires just before its deadline waits again, then ends the waiting read', async (t) => {
    const { path, release } = await markers(t)
    const clock = drainClock()
    const log: string[] = []
    const child = killedForMemory([{ ready: true }], path, log)
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      const pending = child.next()
      pending.catch(() => undefined)
      const exit = clock.now
      await release('kill')
      await until(() => child.killedForMemory, 'the memory exit')
      // The 200 ms timer fires a millisecond short of the deadline: the read keeps waiting.
      clock.set(exit + 199)
      vi.advanceTimersByTime(200)
      assert.strictEqual(await settled(pending), false)
      clock.set(exit + 200)
      vi.advanceTimersByTime(1)
      await expect(within(pending, 500)).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      await child.close()
    }
  })

  test('the drain is timed from after the memory exit is recorded, so output just past 200 ms of the exit is read', async (t) => {
    const { path, release } = await markers(t)
    const clock = drainClock()
    const log: string[] = []
    let exitAt: number | undefined
    // The recorder takes 2 ms to report the exit's early end; only its first report moves the clock.
    // Late output in two steps; the second waits in its own scope, after the first is written.
    const second = onRelease(path('late-2'), "process.stdout.write('not json\\n');")
    const descendant = `process.on('SIGTERM', () => {}); ${onRelease(path('late-1'), `${line({ late: 1 })} (() => { ${second} })();`)} setInterval(() => {}, 1000)`
    const child = spawned(
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'inherit' }); ${line({ ready: true })} ${onRelease(path('kill'), "process.kill(process.pid, 'SIGKILL')")}`,
      {
        counts: [0, 1],
        limits: SMALL,
        log,
        onEndedEarly: () => {
          if (exitAt === undefined) {
            exitAt = clock.now
            clock.set(clock.now + 2)
          }
        },
      },
    )
    try {
      await until(() => log.includes('line {"ready":true}'), 'the first frame')
      await release('kill')
      await until(() => child.killedForMemory, 'the memory exit')
      assert.ok(exitAt !== undefined, log.join(', '))
      // Past 200 ms of the exit, short of 200 ms of the drain's start.
      clock.set(exitAt + 201)
      await release('late-1')
      await until(() => log.includes('line {"late":1}') || log.includes('discarded 11'), 'late-1')
      assert.ok(log.includes('line {"late":1}'), log.join(', '))
      // Past both: malformed output, which would fail the turn if it were read.
      clock.set(exitAt + 203)
      await release('late-2')
      await until(() => log.includes('discarded 9'), 'the output past the drain')
      assert.deepEqual(await readAll(child, 2), {
        frames: [{ ready: true }, { late: 1 }],
        ended: 'agent_memory_exhausted',
      })
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      await child.close()
    }
  })

  test('a failure followed by a memory exit keeps the failure', async () => {
    // The kernel kills the CLI as the app stops it for the cancellation.
    const controller = new AbortController()
    const log: string[] = []
    const child = spawned(
      `process.on('SIGTERM', () => process.kill(process.pid, 'SIGKILL')); ${line({ ready: true })} ${line({ queued: true })} setInterval(() => {}, 1000)`,
      { signal: controller.signal, counts: [0, 1], log },
    )
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      await until(() => log.includes('line {"queued":true}'), 'the queued frame')
      controller.abort()
      await until(() => child.exited, 'the exit')
      assert.strictEqual(child.killedForMemory, true)
      assert.deepEqual(await readAll(child, 0), { frames: [], ended: 'agent_cancelled' })
      await refusedWithoutWrite(() => child.send({ type: 'user' }), /agent_cancelled/, log)
    } finally {
      await child.close()
    }
    await expect(child.next()).rejects.toThrow(/agent_cancelled/)
  })

  test("a cancellation or a refused output during a memory exit's drain wins over the memory exit", async (t) => {
    const { path, release } = await markers(t)
    const failures = {
      // The turn is cancelled.
      cancellation: { late: '', code: 'agent_cancelled', witness: undefined },
      // A descendant prints a line that is not JSON, which the output limits refuse.
      'refused output': {
        late: `process.stdout.write('not json\\n');`,
        code: 'agent_protocol_invalid',
        witness: 'invalid line',
      },
    }
    const earlyEnds = (log: string[]) => log.filter((entry) => entry === 'ended early').length
    for (const [name, { late, code, witness }] of Object.entries(failures)) {
      // The clock stands still, so the drain deadline is never reached, and its timer never runs.
      drainClock()
      const controller = new AbortController()
      const log: string[] = []
      const marker = (suffix: string) => path(`${name}-${suffix}`)
      const child = killedForMemory(
        [{ ready: true }, { last: true }],
        marker,
        log,
        late,
        controller.signal,
      )
      try {
        await killWithFrames(child, log, 2, (suffix) => release(`${name}-${suffix}`))
        // Inside the drain: the output is still open. The kill itself reported one early end.
        assert.ok(!log.includes('close'), log.join(', '))
        const before = earlyEnds(log)
        if (name === 'cancellation') {
          controller.abort()
        } else {
          await release(`${name}-late`)
        }
        // The failure is recorded: the tap hears of a second early end, after the refused line.
        await until(
          () => earlyEnds(log) > before && (!witness || log.includes(witness)),
          `the ${name}`,
        )
        assert.deepEqual(await readAll(child, 2), { frames: [], ended: code }, name)
      } finally {
        vi.restoreAllMocks()
        vi.useRealTimers()
        await child.close()
      }
    }
  })

  test('a send after a memory exit, before the output closes, is refused without a write', async (t) => {
    const { path, release } = await markers(t)
    const log: string[] = []
    const child = killedForMemory([{ ready: true }], path, log)
    try {
      await killWithFrames(child, log, 1, release)
      assert.ok(!log.includes('close'), log.join(', '))
      await refusedWithoutWrite(() => child.send({ type: 'user' }), /agent_input_closed/, log)
      // The refusal does not fail the turn: the frame is read, then the memory exit.
      assert.deepEqual(await readAll(child, 1), {
        frames: [{ ready: true }],
        ended: 'agent_memory_exhausted',
      })
    } finally {
      await child.close()
    }
  })

  test('reap force-kill point and final deadline ignore forward and backward wall-clock jumps', async (t) => {
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
    const advanceByTicks = async (time: ReturnType<typeof manualClock>, totalMs: number) => {
      for (let elapsed = 0; elapsed < totalMs; elapsed += 20) {
        time.advance(20)
        await flush()
      }
    }

    for (const wallJumpMs of [10_000, -60_000]) {
      const time = manualClock(1_000, 1_700_000_000_000)
      useClock(t, time.clock)
      const signals: string[] = []
      const realKill = process.kill.bind(process)
      let childPid: number | undefined
      vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | 0) => {
        if (childPid !== undefined && pid === -childPid) {
          if (signal !== undefined && signal !== 0) {
            signals.push(signal)
          }
          return true
        }
        return realKill(pid, signal)
      }) as typeof process.kill)
      const child = spawned(
        `process.on('SIGTERM', () => {}); ${line({ ready: true })} setInterval(() => {}, 1000)`,
      )
      const rawChild = (child as unknown as { child: ChildProcessWithoutNullStreams }).child
      childPid = rawChild.pid
      assert.ok(childPid !== undefined, 'spawned child has a pid')
      try {
        assert.deepEqual(await within(child.next()), { ready: true })
        const closing = child.close()
        let outcome: 'pending' | 'resolved' | 'rejected' = 'pending'
        let rejectedError: unknown
        closing.then(
          () => {
            outcome = 'resolved'
          },
          (error) => {
            outcome = 'rejected'
            rejectedError = error
          },
        )
        await flush()
        assert.deepEqual(signals, ['SIGTERM'], `wallJumpMs=${wallJumpMs} initial SIGTERM`)
        time.stepWall(wallJumpMs)
        // Before 250 ms monotonic: no SIGKILL and not yet timed out.
        await advanceByTicks(time, 240)
        assert.strictEqual(
          signals.includes('SIGKILL'),
          false,
          `wallJumpMs=${wallJumpMs} must not force-kill before 250 ms monotonic`,
        )
        assert.strictEqual(
          outcome,
          'pending',
          `wallJumpMs=${wallJumpMs} must stay pending at 240 ms`,
        )
        // Crossing 250 ms monotonic triggers SIGKILL; final 2000 ms bound has not elapsed.
        await advanceByTicks(time, 20)
        assert.strictEqual(
          signals.includes('SIGKILL'),
          true,
          `wallJumpMs=${wallJumpMs} must force-kill once 250 ms monotonic elapses`,
        )
        assert.strictEqual(
          outcome,
          'pending',
          `wallJumpMs=${wallJumpMs} must stay pending at 260 ms`,
        )
        // Just before 2000 ms monotonic: still pending.
        await advanceByTicks(time, 1_720)
        assert.strictEqual(
          outcome,
          'pending',
          `wallJumpMs=${wallJumpMs} must stay pending at 1980 ms`,
        )
        // At 2000 ms monotonic: rejects with ResearchReapPendingError.
        await advanceByTicks(time, 20)
        assert.strictEqual(outcome, 'rejected', `wallJumpMs=${wallJumpMs} must reject at 2000 ms`)
        assert.ok(
          rejectedError instanceof ResearchReapPendingError,
          `wallJumpMs=${wallJumpMs} expected ResearchReapPendingError, got ${String(rejectedError)}`,
        )
      } finally {
        vi.restoreAllMocks()
        try {
          realKill(-childPid, 'SIGKILL')
        } catch {
          /* Process group already gone. */
        }
        await new Promise<void>((resolve) => {
          if (rawChild.exitCode !== null || rawChild.signalCode !== null) {
            resolve()
            return
          }
          rawChild.once('close', () => resolve())
        })
      }
    }
  })
})
