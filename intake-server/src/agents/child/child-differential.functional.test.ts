import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi } from 'vitest'
import { spawn as spawnReal } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { performance } from 'node:perf_hooks'
import { Writable } from 'node:stream'
import { AgentChild, DEFAULT_LIMITS, type ChildLimits } from './child.ts'
import type { ChildOutputTap } from '#/agents/raw-output/raw-output.ts'
import { AgentChild as ParentAgentChild } from '#test/support/parent-agent-child.ts'
import { executedTuples, runs } from '@invimport/test-kit'

useSystemClock()

describe('child-differential', () => {
  /**
   * The lifecycle machine against the parent's `AgentChild`, kept verbatim in
   * `support/parent-agent-child.ts`. Both run the same seeded script on a scripted process, clock and
   * timers, and their traces must be identical: every tap call with its exact arguments, every
   * signal and signal-0 probe with its result, every timer with its handle, ref state and clearing,
   * every write with its bytes, every out-of-memory sample, what each read, send and close settled
   * with (error class, code and message), and which of them are still pending after each step.
   *
   * Script steps land between any two of the child's own awaits, timers can fire late or up to half
   * a millisecond early against the clock, and every tap call can take time and, from inside
   * itself, cancel, read, close or throw.
   */

  // The seed searches: how many scripts at the small limits and at the production limits, and from
  // which seed.
  const SEEDS = Number(process.env.CHILD_DIFFERENTIAL_SEEDS ?? runs('intake/child-differential'))
  const PRODUCTION_SEEDS = Number(
    process.env.CHILD_DIFFERENTIAL_PRODUCTION_SEEDS ?? runs('intake/child-differential-production'),
  )
  const FIRST_SEED = Number(process.env.CHILD_DIFFERENTIAL_FIRST_SEED ?? 1)
  // Off to look past a difference that needs a tap acting from inside itself, for the next one.
  const TAP_ACTIONS = process.env.CHILD_DIFFERENTIAL_TAP_ACTIONS !== '0'

  const SMALL_LIMITS: ChildLimits = { frameBytes: 16, outputBytes: 96, queuedBytes: 32 }
  const PID = 4242

  type Child = Pick<
    AgentChild,
    'send' | 'endInput' | 'next' | 'close' | 'exited' | 'killedForMemory'
  >
  type Construct = new (...args: ConstructorParameters<typeof AgentChild>) => Child

  function seeded(seed: number) {
    let value = seed >>> 0
    const next = () => {
      value = (value + 0x6d2b79f5) >>> 0
      let mixed = value
      mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
    return {
      below: (n: number) => Math.floor(next() * n),
      pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
    }
  }

  /** The stdout chunks a script can print, by framing, for one set of limits. */
  interface Chunks {
    lines: Buffer[]
    /** How many of `lines`, from the first, a calm script prints: none of them is refused. */
    calmLines: number
    json: Buffer[]
  }

  const text = (value: string) => Buffer.from(value)

  /** Whole, partial, empty, oversized, invalid UTF-8 and over-the-queue chunks at the small limits. */
  const SMALL_CHUNKS: Chunks = {
    lines: [
      text('{"a":1}\n'),
      text('{"a":1}\n{"b":2}\n'),
      text('{"c":'),
      text('3}\n'),
      text('\n\n'),
      text('{"e":"é"}\n'),
      text('{"f":6}\n{"g":'),
      text('{"h":8'),
      text('null\n{"a":1}\n'),
      text('{"i":"'),
      // Leading whitespace: a partial line that the next line still parses with.
      text('  '),
      text(' \t'),
      text('  '),
      text('{"a":1}\n{"b":2}\nnope\n{"c":3}\n'),
      text(`${'x'.repeat(20)}\n{"d":4}\n`),
      Buffer.from([0x22, 0xff, 0x22, 0x0a]),
      Buffer.from([...Array(20).fill(0xff), 0x0a]),
      text('y'.repeat(20)),
      text('[1,2,3,4,5,6,7]\n[1,2,3,4,5,6,7]\n[1,2,3]\n'),
      text('z'.repeat(70)),
    ],
    calmLines: 13,
    json: [
      text('{"ok":'),
      text('true}'),
      Buffer.from([0x22, 0xc3, 0xa9, 0x22]),
      Buffer.from([0x22, 0xff, 0x22]),
      text('z'.repeat(70)),
    ],
  }

  /**
   * The same shapes at `DEFAULT_LIMITS`, with a dense chunk of short lines that a recursive
   * interpreter cannot take: 60,000 bytes, every one inside the production limits.
   */
  const PRODUCTION_CHUNKS: Chunks = {
    lines: [
      text('{}\n'.repeat(20_000)),
      text('{}\n'.repeat(20_000)),
      text('{}\n'.repeat(20_000)),
      text('{"a":1}\n{"b":2}\n'),
      text('{"a":1}\n{"b":2}\n'),
      text('{"c":'),
      text('3}\n'),
      text(`"${'p'.repeat(200 * 1024)}"\n`),
      text(`"${'q'.repeat(300 * 1024)}"\n`),
      text(`"${'r'.repeat(250 * 1024)}"\n`.repeat(4)),
      text('s'.repeat(300 * 1024)),
      Buffer.from([0x22, 0xff, 0x22, 0x0a]),
    ],
    calmLines: 8,
    json: [text('{"ok":'), text('true}'), text(`"${'t'.repeat(300 * 1024)}"`)],
  }

  /** What a tap call does from inside itself, after it is recorded. */
  type TapAction = 'none' | 'abort' | 'read' | 'close' | 'throw'

  type Step =
    /** Node's `spawn` event; only for a spawn that succeeded. */
    | { kind: 'spawn' }
    /** Node's spawn `error`, which destroys stdin first; only for a spawn that failed. */
    | { kind: 'spawnError' }
    | { kind: 'stdout'; chunk: number }
    | { kind: 'stderr'; size: number; fill: number }
    /**
     * The held stdin write completes while the CLI runs: written, or refused as the pipe's reader
     * has gone (a callback with `EPIPE`, then the stream's `error`).
     */
    | { kind: 'writeDone' }
    | { kind: 'writeFails' }
    /**
     * After the exit or a spawn error, libuv cancels the writes their `destroy()` left in flight: a
     * callback with `ECANCELED` each and no stream `error`, before or after the close.
     */
    | { kind: 'writeCancelled' }
    /** Node's `exit`, which destroys stdin first. */
    | {
        kind: 'exit'
        code: number | null
        signal: NodeJS.Signals | null
        oomKills: number
        /**
         * The output had already closed, so Node emits `close` in the same tick, straight after
         * `exit`'s listeners (lib/internal/child_process.js, `onexit` calls `maybeClose`).
         */
        closeNow?: boolean
      }
    | { kind: 'close' }
    /** The last member of the process group has gone: at any point after the spawn. */
    | { kind: 'groupGone' }
    /** Signal 0 and kills to the group fail with `EPERM` from now until the group is gone. */
    | { kind: 'probesRefused' }
    | { kind: 'abort' }
    | { kind: 'next' }
    | { kind: 'send' }
    | { kind: 'endInput' }
    | { kind: 'closeChild' }
    /** Both clocks move on, and every timer due by then fires in order. */
    | { kind: 'advance'; ms: number }
    /** Both clocks move on and no timer fires: the loop is busy, so the next fire is late. */
    | { kind: 'clock'; ms: number }
    /** The next timer fires: late if the clock has passed it, or half a millisecond early. */
    | { kind: 'fire'; early: boolean }

  type SpawnWrite = 'ok' | 'EPIPE' | 'ENOTCONN' | 'ECANCELED'

  interface Script {
    framing: 'lines' | 'json'
    /** How many app calls come in the constructor's tick, before the spawn's outcome. */
    sameTick: number
    providerIsChild: boolean
    counted: boolean
    spawnFails: boolean
    /**
     * How a failed spawn's pipe answers a write made before Node reports the error: the child that
     * could not exec may not have closed its end yet, so the write completes, or it fails at once
     * with `EPIPE` or `ENOTCONN`, or a write too large to finish at once is cancelled when the
     * error destroys stdin.
     */
    spawnWrite: SpawnWrite
    steps: Step[]
    /** For the n-th tap call: how long it takes, and what it does from inside itself. */
    tapCost: number[]
    tapAction: TapAction[]
    /** A calm script's taps act only when this one is called, so it still reaches the close. */
    actingTap: string | undefined
  }

  /** Where a calm script's taps act: the rarer reports more often. */
  const ACTING_TAPS = [
    'stdoutUnterminated',
    'stdoutUnterminated',
    'stdoutUnterminated',
    'stdoutRefused',
    'stdoutInvalidLine',
    'stdoutLine',
    'stdoutChunk',
    'endedEarly',
    'stderrChunk',
    'providerStarted',
  ]

  /**
   * A script a real process could follow (see `the scripted process behaves as a real child does`):
   * the spawn's outcome is fixed at the call, and its event or error comes first of the process's
   * events; output and the exit only after a spawn; the exit once, with a code or a signal; the close
   * once, after the exit (in its tick or later) or the spawn error; a held write completed or refused
   * only before the exit, and cancelled after it; the group gone, or refusing signals, at any point
   * after a spawn, whenever the exit is reported. The app's calls, the clocks and the timers can come
   * at any point. Each behaviour is listed with its source in notes.md's fake-world table.
   */
  function script(seed: number, chunks: Chunks, length: number): Script {
    const random = seeded(seed)
    // A second stream for the failed spawn's write, so the rest of each seed's script is as before.
    const pipe = seeded(seed + 0x9e3779b9)
    const spawnWrite = pipe.pick<SpawnWrite>(['ok', 'EPIPE', 'ENOTCONN', 'ECANCELED'])
    const framing = random.pick(['lines', 'json'] as const)
    const spawnFails = random.below(8) === 0
    const calm = random.below(2) === 0
    const actingTap = calm ? random.pick(ACTING_TAPS) : undefined
    // A calm script acting from a refusal's report prints refused output too.
    const refusing = actingTap === 'stdoutRefused' || actingTap === 'stdoutInvalidLine'
    // The app may call in before Node's `spawn` event or spawn error, which come on the next tick
    // after the constructor, ahead of anything else the process does.
    const steps: Step[] = Array.from({ length: random.below(3) }, () =>
      random.pick<Step>([
        { kind: 'next' },
        { kind: 'send' },
        { kind: 'endInput' },
        { kind: 'abort' },
        { kind: 'closeChild' },
      ]),
    )
    // Half the failed spawns write before Node reports the error, so each answer is reached.
    if (spawnFails && pipe.below(2) === 0) {
      steps.push({ kind: 'send' })
    }
    const sameTick = steps.length
    steps.push({ kind: spawnFails ? 'spawnError' : 'spawn' })
    const spawned = !spawnFails
    const failed = spawnFails
    let exited = false
    let closed = false
    let gone = false
    let probesRefused = false
    let cancelled = false
    while (steps.length < length) {
      const choices: (() => Step)[] = [
        () => ({ kind: 'next' }),
        () => ({ kind: 'next' }),
        () => ({ kind: 'advance', ms: random.pick([1, 20, 199, 200, 201, 249, 250, 300, 2100]) }),
        () => ({ kind: 'clock', ms: random.pick([1, 20, 200, 250, 2100]) }),
        () => ({ kind: 'fire', early: random.below(2) === 0 }),
        () => ({ kind: 'send' }),
      ]
      // Cancellation, close and refused input end most scripts early, so they come less often, and
      // not at all in a calm script, which mostly runs on to the close.
      if (!calm) {
        choices.push(() => ({ kind: 'endInput' }))
      }
      if (!calm && spawned && !exited) {
        choices.push(() => ({ kind: 'writeFails' }))
      }
      if ((exited || failed) && !cancelled) {
        choices.push(() => ({ kind: 'writeCancelled' }))
      }
      if (!calm && random.below(4) === 0) {
        choices.push(
          () => ({ kind: 'abort' }),
          () => ({ kind: 'closeChild' }),
        )
      }
      if (spawned && !exited) {
        choices.push(() => ({ kind: 'writeDone' }))
      }
      if (spawned && !closed) {
        const menu =
          framing === 'json'
            ? chunks.json
            : chunks.lines.slice(0, calm && !refusing ? chunks.calmLines : undefined)
        choices.push(
          () => ({ kind: 'stdout', chunk: random.below(menu.length) }),
          () => ({ kind: 'stdout', chunk: random.below(menu.length) }),
          () => ({ kind: 'stdout', chunk: random.below(menu.length) }),
          () => ({
            kind: 'stderr',
            size: calm ? 10 : random.pick([10, 10, 10, 70 * 1024]),
            fill: random.below(256),
          }),
        )
        if (!exited) {
          choices.push(() => {
            const signal = random.pick([null, null, 'SIGKILL', 'SIGKILL', 'SIGTERM'] as const)
            return {
              kind: 'exit',
              code: signal ? null : random.pick([0, 1]),
              signal,
              oomKills: random.pick([0, 1]),
              closeNow: random.below(4) === 0,
            }
          })
        }
      }
      if ((exited || failed) && !closed) {
        // A calm script closes soon after the exit, often with a line still unterminated.
        choices.push(...Array.from({ length: calm ? 6 : 1 }, () => (): Step => ({ kind: 'close' })))
      }
      // The group's lifetime is the process's and its descendants', not when Node reports the exit:
      // a CLI with no descendants is already gone when its exit is delivered.
      if (spawned && !gone) {
        choices.push(() => ({ kind: 'groupGone' }))
      }
      if (spawned && !gone && !probesRefused) {
        choices.push(() => ({ kind: 'probesRefused' }))
      }
      const step = random.pick(choices)()
      exited ||= step.kind === 'exit'
      closed ||= step.kind === 'close' || (step.kind === 'exit' && step.closeNow === true)
      gone ||= step.kind === 'groupGone'
      probesRefused ||= step.kind === 'probesRefused'
      cancelled ||= step.kind === 'writeCancelled'
      steps.push(step)
    }
    const acting: TapAction[] = ['abort', 'read', 'close', 'throw']
    const actions: TapAction[] = calm ? acting : ['none', 'none', 'none', 'none', 'none', 'none']
    if (!calm) {
      actions.push('none', 'none', ...acting)
    }
    return {
      framing,
      sameTick,
      providerIsChild: random.below(2) === 0,
      counted: random.below(4) !== 0,
      spawnFails,
      steps,
      tapCost: Array.from({ length: 200 }, () => random.pick([0, 0, 0, 1, 2])),
      tapAction: Array.from({ length: 200 }, () => (TAP_ACTIONS ? random.pick(actions) : 'none')),
      actingTap,
      spawnWrite,
    }
  }

  interface Timer {
    id: number
    kind: 'timeout' | 'delay'
    ms: number
    at: number
    fn: () => void
    done: boolean
    ref: boolean
  }

  /** Exact bytes, short ones in full and long ones by hash. */
  function exact(bytes: Buffer) {
    return bytes.length <= 64
      ? bytes.toString('hex')
      : `${bytes.length}:${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`
  }

  function described(error: unknown) {
    const value = error as { constructor?: { name?: string }; code?: unknown; message?: unknown }
    return { class: value?.constructor?.name, code: value?.code, message: value?.message }
  }

  const epipe = () =>
    Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' })
  const enotconn = () =>
    Object.assign(new Error('write ENOTCONN'), { code: 'ENOTCONN', errno: -57, syscall: 'write' })
  const ecanceled = () =>
    Object.assign(new Error('write ECANCELED'), { code: 'ECANCELED', errno: -89, syscall: 'write' })

  /**
   * The child's stdin: a real `Writable`, so writes after `end()` and on a destroyed stream behave
   * as Node's do. Its writes are held until the script completes or refuses them, as the pipe's
   * reader would; a failed spawn's pipe answers as `Script.spawnWrite` says.
   */
  class ScriptedInput extends Writable {
    readonly held: ((error?: Error | null) => void)[] = []

    constructor(
      private readonly written: (chunk: Buffer) => void,
      /** A failed spawn's pipe, and how it answers a write; undefined for a running CLI. */
      private readonly unconnected: SpawnWrite | undefined,
    ) {
      super()
    }

    override _write(chunk: Buffer, _encoding: string, callback: (error?: Error | null) => void) {
      this.written(chunk)
      switch (this.unconnected) {
        case 'ok':
          callback(null)
          return
        case 'EPIPE':
          callback(epipe())
          return
        case 'ENOTCONN':
          callback(enotconn())
          return
        case 'ECANCELED':
        case undefined:
          this.held.push(callback)
      }
    }
  }

  /** The scripted process, clocks and timers both children see, and the trace they write. */
  class World {
    now = 1000
    trace: string[] = []
    reached = new Set<string>()
    timers: Timer[] = []
    nextTimer = 1
    /** The process group: none for a failed spawn, refusing while signals fail with `EPERM`. */
    group: 'none' | 'alive' | 'refusing' | 'gone' = 'none'
    exited = false
    proc: (EventEmitter & Record<string, unknown>) | undefined
    stdin: ScriptedInput | undefined
    taps = 0
    child: Child | undefined
    controller = new AbortController()
    operations = new Map<string, 'pending' | 'settled'>()
    /** Numbers each app operation as it starts, before any tap it runs can start another. */
    started = 0
    /** The timer whose callback is running now, if any. */
    firing: Timer | undefined
    exitCode: number | null = null
    exitSignal: NodeJS.Signals | null = null
    /** The out-of-memory counts the next samples return; the exit sets the one after the start. */
    counts: (number | undefined)[] = [0, 1]

    constructor(readonly plan: Script) {}

    log(kind: string, detail?: unknown) {
      const clock = Math.round((this.now - 1000) * 10) / 10
      this.trace.push(`${clock} ${kind}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`)
    }

    setTimeout(fn: () => void, ms: number) {
      const timer = this.arm('timeout', fn, ms)
      const handle = {
        unref: () => {
          timer.ref = false
          this.log('unref', timer.id)
          return handle
        },
        ref: () => {
          timer.ref = true
          this.log('ref', timer.id)
          return handle
        },
        timer,
      }
      return handle
    }

    clearTimeout(handle: unknown) {
      const timer = (handle as { timer?: Timer } | undefined)?.timer
      if (!timer) {
        return
      }
      this.log('clearTimeout', { id: timer.id, done: timer.done })
      timer.done = true
    }

    delay(ms: number) {
      return new Promise<void>((resolve) => this.arm('delay', resolve, ms))
    }

    private arm(kind: Timer['kind'], fn: () => void, ms: number) {
      const timer: Timer = {
        id: this.nextTimer++,
        kind,
        ms,
        at: this.now + ms,
        fn,
        done: false,
        ref: true,
      }
      this.timers.push(timer)
      this.log('arm timer', { id: timer.id, ms })
      return timer
    }

    kill(pid: number, signal: NodeJS.Signals | 0) {
      if (pid !== -PID) {
        throw new Error(`unexpected kill of ${pid}`)
      }
      const result =
        this.group === 'alive' ? 'alive' : this.group === 'refusing' ? 'EPERM' : 'ESRCH'
      this.log(signal === 0 ? 'probe' : `kill ${signal}`, result)
      if (result === 'EPERM' && signal === 0) {
        this.reached.add('probe refused')
      }
      if (signal === 'SIGKILL' && this.firing?.kind === 'timeout' && this.firing.ms === 250) {
        this.reached.add('escalation kill')
      }
      if (
        signal === 'SIGKILL' &&
        (this.firing?.kind === 'delay' ||
          (this.firing?.kind === 'timeout' && this.firing.ms === 20))
      ) {
        this.reached.add('reap kill')
      }
      if (result === 'ESRCH') {
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH', errno: -3, syscall: 'kill' })
      }
      if (result === 'EPERM') {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM', errno: -1, syscall: 'kill' })
      }
      return true
    }

    spawn() {
      const proc = new EventEmitter() as EventEmitter & Record<string, unknown>
      const stdin = new ScriptedInput(
        (chunk) => this.log('write', chunk.toString()),
        this.plan.spawnFails ? this.plan.spawnWrite : undefined,
      )
      const write = stdin.write.bind(stdin) as (...args: unknown[]) => boolean
      stdin.write = ((...args: unknown[]) => {
        if (this.plan.spawnFails && !stdin.destroyed && !stdin.writableEnded) {
          this.reached.add(`failed spawn write ${this.plan.spawnWrite}`)
        }
        if (stdin.destroyed) {
          this.reached.add('write on destroyed stdin')
        } else if (stdin.writableEnded) {
          this.reached.add('write after end')
        }
        return write(...args)
      }) as typeof stdin.write
      stdin.on('error', (error) => this.log('stdin error', described(error)))
      // A failed spawn has no PID and no group.
      Object.assign(proc, {
        pid: this.plan.spawnFails ? undefined : PID,
        stdin,
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      })
      this.group = this.plan.spawnFails ? 'none' : 'alive'
      this.proc = proc
      this.stdin = stdin
      return proc
    }

    tap(): ChildOutputTap {
      const report = (name: string, args: unknown[]) => {
        const index = this.taps
        this.taps += 1
        this.log(`tap ${name}`, args)
        this.now += this.plan.tapCost[index] ?? 0
        const acts = this.plan.actingTap === undefined || this.plan.actingTap === name
        const action = acts ? (this.plan.tapAction[index] ?? 'none') : 'none'
        if (action === 'none' || !this.child) {
          return
        }
        this.reached.add(`${action} from ${name}`)
        this.log(`from tap: ${action}`)
        switch (action) {
          case 'abort':
            this.controller.abort()
            return
          case 'read':
            this.read('inner')
            return
          case 'close':
            this.close('inner')
            return
          case 'throw':
            throw new Error('tap failed')
        }
      }
      return {
        providerStarted: () => report('providerStarted', []),
        stdoutChunk: (count) => report('stdoutChunk', [count]),
        stdoutLine: (line, frame) => {
          this.reached.add('line accepted')
          report('stdoutLine', [exact(line), frame])
        },
        stdoutInvalidLine: (count, rest) => {
          this.reached.add('invalid line')
          report('stdoutInvalidLine', [count, rest])
        },
        stdoutRefused: (count, reason) => {
          this.reached.add(`refused: ${reason}`)
          report('stdoutRefused', [count, reason])
        },
        stdoutPartialLine: (count) => report('stdoutPartialLine', [count]),
        stdoutDiscarded: (count) => {
          this.reached.add('output discarded')
          report('stdoutDiscarded', [count])
        },
        stdoutUnterminated: (count) => {
          this.reached.add('unterminated line')
          report('stdoutUnterminated', [count])
        },
        stderrChunk: (chunk, accepted) => {
          if (!accepted) {
            this.reached.add('stderr refused')
          }
          report('stderrChunk', [exact(chunk), accepted])
        },
        endedEarly: () => report('endedEarly', []),
      }
    }

    /** Starts an app operation and records how it settles. */
    private track(id: string, operation: Promise<unknown>) {
      this.operations.set(id, 'pending')
      operation.then(
        (value) => {
          this.operations.set(id, 'settled')
          // A read's end has its own tag, so a `null` frame cannot pass for it.
          if (value === undefined) {
            this.log(id.includes(' read ') ? `${id} eof` : `${id} ok`)
            return
          }
          if (value === null) {
            this.reached.add('null frame read')
          }
          this.log(`${id} ok`, value)
        },
        (error: unknown) => {
          this.operations.set(id, 'settled')
          const detail = described(error)
          if (detail.code === 'agent_memory_exhausted') {
            this.reached.add('memory exhausted read')
          }
          if (detail.code === 'research_reap_unconfirmed') {
            this.reached.add('reap pending')
          }
          this.log(`${id} !!`, detail)
        },
      )
    }

    read(label: string) {
      this.track(`${label} read ${(this.started += 1)}`, this.child!.next())
    }

    send() {
      const n = (this.started += 1)
      this.track(`send ${n}`, this.child!.send({ type: 'user', n }))
    }

    close(label: string) {
      this.track(`${label} close ${(this.started += 1)}`, this.child!.close())
    }

    pending() {
      return [...this.operations].filter(([, state]) => state === 'pending').map(([id]) => id)
    }

    private async dispatch(timer: Timer) {
      timer.done = true
      this.log('fire', { id: timer.id, late: Math.round((this.now - timer.at) * 10) / 10 })
      // What the timer's callback and its continuations do is attributed to it.
      this.firing = timer
      try {
        timer.fn()
        await settle()
      } finally {
        this.firing = undefined
      }
    }

    // TODO(#482): Node runs every due timer of one duration's list before the next list.
    private nextDue() {
      return this.timers
        .filter((timer) => !timer.done)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
    }

    /** Runs every timer due by `until`, in order, letting each one's continuations run. */
    async advance(until: number) {
      for (;;) {
        const due = this.nextDue()
        if (!due || due.at > until) {
          break
        }
        this.now = Math.max(this.now, due.at)
        await this.dispatch(due)
      }
      this.now = Math.max(this.now, until)
    }

    /** Fires the next timer alone: late when the clock has passed it, else at or just before it. */
    async fire(early: boolean) {
      const due = this.nextDue()
      if (!due) {
        return
      }
      if (due.at < this.now) {
        this.reached.add('timer fired late')
      } else if (early && this.now < due.at) {
        // Early by 1 ms (integer-aligned so ParentAgentChild's floored Date.now() and AgentChild's
        // monotonic clock.now() agree on reap boundaries; fractional monotonic boundaries are
        // verified separately below), never before the clock already reads.
        this.now = Math.max(this.now, due.at - 1)
        if (this.now < due.at) {
          this.reached.add('timer fired early')
        }
      } else {
        this.now = due.at
      }
      await this.dispatch(due)
    }
  }

  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

  /** Installs the world's spawn, clocks, timers and signals for one run, and removes them after. */
  function install(world: World) {
    const require = createRequire(import.meta.url)
    const childProcess = require('node:child_process') as { spawn: () => unknown }
    const timersPromises = require('node:timers/promises') as {
      setTimeout: (ms: number) => unknown
    }
    vi.spyOn(childProcess, 'spawn').mockImplementation(() => world.spawn())
    vi.spyOn(timersPromises, 'setTimeout').mockImplementation((ms: number) => world.delay(ms))
    syncBuiltinESMExports()
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) =>
      world.setTimeout(fn, ms)) as unknown as typeof setTimeout)
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation((handle: unknown) =>
      world.clearTimeout(handle),
    )
    vi.spyOn(performance, 'now').mockImplementation(() => world.now)
    vi.spyOn(Date, 'now').mockImplementation(() => 1_700_000_000_000 + Math.floor(world.now))
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal: NodeJS.Signals | 0) =>
      world.kill(pid, signal)) as typeof process.kill)
    return () => {
      vi.restoreAllMocks()
      vi.useRealTimers()
      syncBuiltinESMExports()
    }
  }

  /** Runs one script step against the world's process, or as the app. */
  async function perform(world: World, plan: Script, chunks: Chunks, step: Step) {
    const proc = world.proc!
    const stdin = world.stdin!
    switch (step.kind) {
      case 'spawn':
        proc.emit('spawn')
        return
      case 'spawnError': {
        world.reached.add('spawn failed')
        // Node runs a spawn error through the exit handler: stdin is destroyed, then `error` is
        // emitted instead of `exit` (lib/internal/child_process.js, `onErrorNT` and `onexit`).
        stdin.destroy()
        const error = Object.assign(new Error('spawn /bin/cli ENOENT'), {
          code: 'ENOENT',
          errno: -2,
          syscall: 'spawn /bin/cli',
          path: '/bin/cli',
          spawnargs: [],
        })
        world.exitCode = -2
        proc.emit('error', error)
        return
      }
      case 'stdout': {
        const menu = plan.framing === 'lines' ? chunks.lines : chunks.json
        ;(proc.stdout as EventEmitter).emit('data', Buffer.from(menu[step.chunk]))
        return
      }
      case 'stderr':
        ;(proc.stderr as EventEmitter).emit('data', Buffer.alloc(step.size, step.fill))
        return
      case 'writeDone':
        stdin.held.shift()?.(null)
        return
      case 'writeFails': {
        const held = stdin.held.shift()
        if (held) {
          world.reached.add('write failed in flight')
          held(epipe())
        }
        return
      }
      case 'writeCancelled':
        while (stdin.held.length) {
          world.reached.add(
            world.exited ? 'write cancelled at exit' : 'write cancelled at spawn error',
          )
          stdin.held.shift()!(ecanceled())
        }
        return
      case 'exit':
        world.counts[0] = step.oomKills
        world.exitCode = step.code
        world.exitSignal = step.signal
        if (step.signal === 'SIGKILL' && step.oomKills > 0 && plan.counted) {
          world.reached.add('memory exit')
        }
        if (world.group === 'gone') {
          world.reached.add('group gone at exit')
        }
        world.exited = true
        // Node destroys stdin before it emits `exit` (lib/internal/child_process.js, `onexit`).
        stdin.destroy()
        proc.emit('exit', step.code, step.signal)
        if (step.closeNow) {
          world.reached.add('close in the exit tick')
          await perform(world, plan, chunks, { kind: 'close' })
        }
        return
      case 'close':
        if (world.group !== 'gone') {
          world.reached.add('close before the group is gone')
        }
        proc.emit('close', world.exitCode, world.exitSignal)
        return
      case 'groupGone':
        world.group = 'gone'
        return
      case 'probesRefused':
        world.group = 'refusing'
        return
      case 'abort':
        world.controller.abort()
        return
      case 'next':
        world.read('app')
        return
      case 'send':
        world.send()
        return
      case 'endInput':
        world.child!.endInput()
        return
      case 'closeChild':
        world.close('app')
        return
      case 'advance':
        await world.advance(world.now + step.ms)
        return
      case 'clock':
        world.now += step.ms
        return
      case 'fire':
        await world.fire(step.early)
        return
    }
  }

  /** Runs `plan` against one implementation and returns its trace and the cases it reached. */
  async function traced(
    Implementation: Construct,
    plan: Script,
    limits: ChildLimits,
    chunks: Chunks,
  ) {
    const world = new World(plan)
    const counts = world.counts
    const restore = install(world)
    try {
      const child = new Implementation(
        '/bin/cli',
        [],
        '/',
        {},
        world.controller.signal,
        plan.framing,
        limits,
        plan.counted
          ? () => {
              const sample = counts.shift()
              world.log('oom sample', sample ?? null)
              return sample
            }
          : undefined,
        { tap: world.tap(), providerIsChild: plan.providerIsChild },
      )
      world.child = child
      for (const [index, step] of plan.steps.entries()) {
        world.log(
          '>',
          step.kind === 'stdout'
            ? {
                ...step,
                bytes: exact((plan.framing === 'lines' ? chunks.lines : chunks.json)[step.chunk]),
              }
            : step,
        )
        try {
          await perform(world, plan, chunks, step)
        } catch (error) {
          world.log('step threw', described(error))
        }
        if (index < plan.sameTick) {
          continue
        }
        await settle()
        world.log('state', {
          exited: child.exited,
          memory: child.killedForMemory,
          pending: world.pending(),
        })
      }
      // An exited or failed CLI's in-flight writes are always cancelled in the end.
      if ((world.exited || plan.spawnFails) && world.stdin!.held.length) {
        world.log('>', { kind: 'writeCancelled' })
        await perform(world, plan, chunks, { kind: 'writeCancelled' })
        await settle()
      }
      // Let every timer and reap the script started run out.
      await world.advance(world.now + 5000)
      await settle()
      world.log('end', { pending: world.pending() })
    } finally {
      restore()
    }
    return world
  }

  /** The first line where two traces part, with the lines before it for context. */
  function firstDifference(parent: string[], machine: string[]) {
    const length = Math.max(parent.length, machine.length)
    for (let n = 0; n < length; n += 1) {
      if (parent[n] !== machine[n]) {
        return [
          ...parent.slice(Math.max(0, n - 12), n).map((line) => `  ${line.slice(0, 300)}`),
          `- parent:  ${parent[n]?.slice(0, 300) ?? '(end)'}`,
          `+ machine: ${machine[n]?.slice(0, 300) ?? '(end)'}`,
        ].join('\n')
      }
    }
    return undefined
  }

  /** Runs the seed search and returns the mismatches and the cases the parent's traces reached. */
  async function search(
    seeds: number,
    limits: ChildLimits,
    chunks: Chunks,
    length: number,
    executed: ReturnType<typeof executedTuples>,
  ) {
    const mismatches: string[] = []
    const reached = new Map<string, number>()
    try {
      for (let seed = FIRST_SEED; seed < FIRST_SEED + seeds; seed += 1) {
        executed.add(seed, length)
        const plan = script(seed, chunks, length)
        const parent = await traced(ParentAgentChild as unknown as Construct, plan, limits, chunks)
        const machine = await traced(AgentChild, plan, limits, chunks)
        for (const name of parent.reached) {
          reached.set(name, (reached.get(name) ?? 0) + 1)
        }
        const difference = firstDifference(parent.trace, machine.trace)
        if (difference) {
          mismatches.push(`seed ${seed} (${plan.framing})\n${difference}`)
          if (mismatches.length >= 3) {
            break
          }
        }
      }
    } finally {
      executed.report()
    }
    return { mismatches, reached }
  }

  /** The variant: the limits and whether taps act from inside themselves both change the scripts. */
  function variant(limits: string) {
    return `${limits}${TAP_ACTIONS ? '' : '-no-tap-actions'}`
  }

  /** The orderings the small-limit search must reach, so a weaker generator fails this test. */
  const REQUIRED = [
    'line accepted',
    'invalid line',
    'refused: frame limit',
    'refused: queue limit',
    'refused: output limit',
    'unterminated line',
    'stderr refused',
    'output discarded',
    'memory exit',
    'memory exhausted read',
    'escalation kill',
    'reap kill',
    'reap pending',
    'spawn failed',
    'failed spawn write ok',
    'failed spawn write EPIPE',
    'failed spawn write ENOTCONN',
    'failed spawn write ECANCELED',
    'write after end',
    'write on destroyed stdin',
    'write failed in flight',
    'close before the group is gone',
    'group gone at exit',
    'close in the exit tick',
    'probe refused',
    'write cancelled at exit',
    'null frame read',
    'timer fired early',
    'timer fired late',
    ...(['abort', 'read', 'close', 'throw'] as const).flatMap((action) =>
      ['stdoutChunk', 'stdoutLine', 'stdoutRefused', 'stdoutPartialLine', 'endedEarly'].map(
        (tap) => `${action} from ${tap}`,
      ),
    ),
    'abort from stdoutInvalidLine',
    'abort from stderrChunk',
    'close from stdoutUnterminated',
    'read from stdoutUnterminated',
  ]

  test('the lifecycle machine traces exactly as the parent child does, on seeded scripts', async () => {
    const { mismatches, reached } = await search(
      SEEDS,
      SMALL_LIMITS,
      SMALL_CHUNKS,
      30,
      executedTuples('intake/child-differential', variant('small-limits')),
    )
    process.stdout.write(
      `scripts reaching each case: ${JSON.stringify(Object.fromEntries(reached))}\n`,
    )
    assert.deepEqual(mismatches, [], mismatches.join('\n\n'))
    if (FIRST_SEED === 1 && SEEDS >= 600 && TAP_ACTIONS) {
      assert.deepEqual(
        REQUIRED.filter((name) => !reached.has(name)),
        [],
        'the generator no longer reaches these orderings',
      )
    }
  })

  test('the lifecycle machine traces exactly as the parent child does, at the production limits', async () => {
    const { mismatches, reached } = await search(
      PRODUCTION_SEEDS,
      DEFAULT_LIMITS,
      PRODUCTION_CHUNKS,
      20,
      executedTuples('intake/child-differential-production', variant('production-limits')),
    )
    process.stdout.write(
      `scripts reaching each case: ${JSON.stringify(Object.fromEntries(reached))}\n`,
    )
    assert.deepEqual(mismatches, [], mismatches.join('\n\n'))
  })

  /**
   * Each stdin and spawn behaviour the scripted process models, observed on a real child and on the
   * scripted one. Node 24's `Writable` gives `write after end()` a callback and an `error` event with
   * `ERR_STREAM_WRITE_AFTER_END`, and a write on a destroyed stream a callback alone with
   * `ERR_STREAM_DESTROYED` (lib/internal/streams/writable.js, `_write`); a refused in-flight write
   * calls back with `EPIPE` and then errors the stream (lib/internal/stream_base_commons.js,
   * `onWriteComplete`; writable.js, `onwrite`); `exit` and a spawn `error` both destroy stdin first,
   * a failed spawn has no PID, and it closes with code -2 and no `exit`
   * (lib/internal/child_process.js, `spawn`, `onErrorNT` and `onexit`).
   */
  test('the scripted process behaves as a real child does', async () => {
    type Observed = string[]
    const code = (error: Error | null | undefined) =>
      error ? `${error.constructor.name} ${(error as { code?: string }).code}` : 'ok'
    const observe = (
      proc: EventEmitter & Record<string, unknown>,
      seen: Observed,
      probe: () => string,
    ) => {
      const stdin = proc.stdin as Writable
      proc.on('close', (exit) => seen.push(`close ${exit} group ${probe()}`))
      stdin.on('error', (error) => seen.push(`stdin error ${code(error)}`))
      proc.on('error', (error: Error) => {
        seen.push(`error ${code(error)} stdin destroyed=${stdin.destroyed}`)
        stdin.write('late\n', (failure) => seen.push(`write after error ${code(failure)}`))
      })
      proc.on('exit', () => {
        seen.push(`exit stdin destroyed=${stdin.destroyed} group ${probe()}`)
        stdin.write('late\n', (failure) => seen.push(`write after exit ${code(failure)}`))
      })
      return stdin
    }
    const wait = (ms: number) =>
      new Promise((resolve) => setImmediate(() => setTimeoutReal(resolve, ms)))
    const setTimeoutReal = globalThis.setTimeout
    const probeOf = (pid: number | undefined) => () => {
      if (pid === undefined) {
        return 'none'
      }
      try {
        process.kill(-pid!, 0)
        return 'alive'
      } catch (error) {
        return String((error as NodeJS.ErrnoException).code)
      }
    }
    // A descendant in the CLI's group that holds only its input open.
    const holdingInput = `require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 400)'], { stdio: ['inherit', 'ignore', 'ignore'] }); setTimeout(() => process.exit(0), 150)`
    // A descendant in the CLI's group that holds its stdio open, as a CLI's tool process can.
    const holding = `require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 400)'], { stdio: 'inherit' }); setTimeout(() => process.exit(0), 150)`

    const real = {
      async failedSpawn() {
        const seen: Observed = []
        const proc = spawnReal('/nonexistent/cli', [], { detached: true, stdio: 'pipe' })
        seen.push(`pid ${proc.pid}`)
        const closed = new Promise((resolve) => proc.on('close', resolve))
        const stdin = observe(proc as never, seen, probeOf(proc.pid))
        stdin.write('early\n', (error) => seen.push(`write before error ${code(error)}`))
        await closed
        await wait(20)
        return seen
      },
      async writeAfterEnd() {
        const seen: Observed = []
        const proc = spawnReal(
          process.execPath,
          ['-e', 'process.stdin.resume(); setTimeout(() => {}, 200)'],
          {
            detached: true,
            stdio: 'pipe',
          },
        )
        const closed = new Promise((resolve) => proc.on('close', resolve))
        const stdin = observe(proc as never, seen, probeOf(proc.pid))
        await new Promise((resolve) => proc.once('spawn', resolve))
        await new Promise((resolve) =>
          stdin.write('a\n', (error) => resolve(seen.push(`write ${code(error)}`))),
        )
        stdin.end()
        stdin.write('x\n', (error) => seen.push(`write after end ${code(error)}`))
        await wait(20)
        // The child is still running: what follows its exit is the next case's.
        const before = [...seen]
        await closed
        return before
      },
      async refusedInFlight() {
        const seen: Observed = []
        const proc = spawnReal(process.execPath, ['-e', 'setTimeout(() => process.exit(3), 150)'], {
          detached: true,
          stdio: 'pipe',
        })
        const closed = new Promise((resolve) => proc.on('close', resolve))
        const stdin = observe(proc as never, seen, probeOf(proc.pid))
        await new Promise((resolve) => proc.once('spawn', resolve))
        stdin.write(Buffer.alloc(1 << 20), (error) => seen.push(`write in flight ${code(error)}`))
        await closed
        await wait(20)
        return seen
      },
      async cancelledAfterClose() {
        const seen: Observed = []
        const proc = spawnReal(process.execPath, ['-e', holdingInput], {
          detached: true,
          stdio: 'pipe',
        })
        const stdin = observe(proc as never, seen, probeOf(proc.pid))
        await new Promise((resolve) => proc.once('spawn', resolve))
        stdin.write(Buffer.alloc(1 << 20), (error) => seen.push(`write in flight ${code(error)}`))
        await new Promise((resolve) => proc.on('close', resolve))
        await wait(100)
        return seen
      },
      async cancelledAtExit() {
        const seen: Observed = []
        const proc = spawnReal(process.execPath, ['-e', holding], { detached: true, stdio: 'pipe' })
        const closed = new Promise((resolve) => proc.on('close', resolve))
        const stdin = observe(proc as never, seen, probeOf(proc.pid))
        await new Promise((resolve) => proc.once('spawn', resolve))
        stdin.write(Buffer.alloc(1 << 20), (error) => seen.push(`write in flight ${code(error)}`))
        await closed
        await wait(20)
        return seen
      },
    }

    const scripted = {
      async run(
        plan: Partial<Script>,
        drive: (
          world: World,
          proc: EventEmitter & Record<string, unknown>,
          stdin: Writable,
          seen: Observed,
        ) => Promise<void>,
      ) {
        const world = new World({ spawnFails: false, ...plan } as Script)
        const seen: Observed = []
        const proc = world.spawn()
        const stdin = observe(proc, seen, () => {
          if (world.group === 'none') {
            return 'none'
          }
          try {
            world.kill(-PID, 0)
            return 'alive'
          } catch (error) {
            return String((error as NodeJS.ErrnoException).code)
          }
        })
        await drive(world, proc, stdin, seen)
        await wait(20)
        return seen
      },
      failedSpawn(spawnWrite: SpawnWrite) {
        return scripted.run({ spawnFails: true, spawnWrite }, async (world, proc, stdin, seen) => {
          seen.push(`pid ${proc.pid}`)
          stdin.write('early\n', (error) => seen.push(`write before error ${code(error)}`))
          // Node queues the spawn error at the call, ahead of the write's callback.
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'spawnError' })
          await settle()
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'writeCancelled' })
          await settle()
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'close' })
        })
      },
      writeAfterEnd() {
        return scripted.run({}, async (world, _proc, stdin, seen) => {
          stdin.write('a\n', (error) => seen.push(`write ${code(error)}`))
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'writeDone' })
          await settle()
          stdin.end()
          stdin.write('x\n', (error) => seen.push(`write after end ${code(error)}`))
          await settle()
        })
      },
      refusedInFlight(closeNow: boolean) {
        return scripted.run({}, async (world, _proc, stdin, seen) => {
          stdin.write(Buffer.alloc(1 << 20), (error) => seen.push(`write in flight ${code(error)}`))
          await settle()
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'writeFails' })
          await settle()
          // No descendant: the group is gone by the time Node reports the exit.
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'groupGone' })
          await perform(world, world.plan, SMALL_CHUNKS, {
            kind: 'exit',
            code: 3,
            signal: null,
            oomKills: 0,
            closeNow,
          })
          if (!closeNow) {
            await settle()
            await perform(world, world.plan, SMALL_CHUNKS, { kind: 'close' })
          }
        })
      },
      /**
       * A write in flight when the CLI exits while a descendant holds its stdio. The descendant's
       * exit closes the output; the group answers the probe until it is reaped, so the close can see
       * it either way. With the output closed early, the cancellation can land on either side of it.
       */
      cancelled(order: 'cancelFirst' | 'closeNow' | 'closeFirst', goneAtClose: boolean) {
        return scripted.run({}, async (world, _proc, stdin, seen) => {
          stdin.write(Buffer.alloc(1 << 20), (error) => seen.push(`write in flight ${code(error)}`))
          await settle()
          const close = async () => {
            if (goneAtClose) {
              await perform(world, world.plan, SMALL_CHUNKS, { kind: 'groupGone' })
            }
            await perform(world, world.plan, SMALL_CHUNKS, { kind: 'close' })
            await settle()
          }
          await perform(world, world.plan, SMALL_CHUNKS, {
            kind: 'exit',
            code: 0,
            signal: null,
            oomKills: 0,
            closeNow: order === 'closeNow',
          })
          await settle()
          if (order === 'closeFirst') {
            await close()
          }
          await perform(world, world.plan, SMALL_CHUNKS, { kind: 'writeCancelled' })
          await settle()
          if (order === 'cancelFirst') {
            await close()
          }
        })
      },
    }

    // Node emits the close in the exit's tick or a later one, as the output's end is read; the
    // scripted process does either, and the real one must match one of them.
    const cancellations = (['cancelFirst', 'closeNow', 'closeFirst'] as const).flatMap((order) =>
      [false, true].map((gone) => () => scripted.cancelled(order, gone)),
    )
    const cases: [string, () => Promise<Observed>, (() => Promise<Observed>)[]][] = [
      // Whether the failed child's end of the pipe is still open when the write lands is a race.
      [
        'failedSpawn',
        real.failedSpawn,
        (['ok', 'EPIPE', 'ENOTCONN', 'ECANCELED'] as const).map(
          (spawnWrite) => () => scripted.failedSpawn(spawnWrite),
        ),
      ],
      ['writeAfterEnd', real.writeAfterEnd, [scripted.writeAfterEnd]],
      [
        'refusedInFlight',
        real.refusedInFlight,
        [() => scripted.refusedInFlight(true), () => scripted.refusedInFlight(false)],
      ],
      ['cancelledAtExit', real.cancelledAtExit, cancellations],
      ['cancelledAfterClose', real.cancelledAfterClose, cancellations],
    ]
    for (const [name, observeReal, alternatives] of cases) {
      const observed = await observeReal()
      process.stdout.write(`${name}: ${JSON.stringify(observed)}\n`)
      const modelled = await Promise.all(alternatives.map((run) => run()))
      // TODO(#513): under heavy load a real trace can end in an outcome no alternative models, such as `group EPERM`.
      assert.ok(
        modelled.some((each) => JSON.stringify(each) === JSON.stringify(observed)),
        `${name}: real ${JSON.stringify(observed)}, scripted ${JSON.stringify(modelled)}`,
      )
    }
  })

  /** A fixed script, for a case asserted directly on both implementations. */
  function fixed(steps: Step[], lines: Buffer[] = []): [Script, Chunks] {
    const plan: Script = {
      framing: 'lines',
      sameTick: 0,
      providerIsChild: false,
      counted: false,
      spawnFails: false,
      spawnWrite: 'ok',
      steps,
      tapCost: [],
      tapAction: [],
      actingTap: undefined,
    }
    return [plan, { lines, calmLines: lines.length, json: [] }]
  }

  /** What each app operation settled with, by its id, from a trace. */
  function settled(trace: string[]) {
    return trace
      .map((line) => /^\S+ ((?:app read|send|app close) \d+) (ok|eof|!!)(?: (.*))?$/.exec(line))
      .filter((match) => match !== null)
      .map(([, id, how, detail]) => `${id} ${how}${detail ? ` ${detail}` : ''}`)
  }

  const implementations: [string, Construct][] = [
    ['parent', ParentAgentChild as unknown as Construct],
    ['machine', AgentChild],
  ]

  test('a write the exit cancels rejects its send as a closed input, and fails nothing else', async () => {
    const [plan, chunks] = fixed([
      { kind: 'spawn' },
      { kind: 'send' },
      { kind: 'exit', code: 0, signal: null, oomKills: 0 },
      { kind: 'writeCancelled' },
      { kind: 'groupGone' },
      { kind: 'close' },
      { kind: 'next' },
    ])
    for (const [name, Implementation] of implementations) {
      const world = await traced(Implementation, plan, SMALL_LIMITS, chunks)
      assert.deepEqual(
        settled(world.trace),
        [
          'send 1 !! {"class":"NativeSessionError","code":"agent_input_closed","message":"agent_input_closed"}',
          'app read 2 eof',
        ],
        name,
      )
      assert.ok(!world.trace.some((line) => line.includes('stdin error')), name)
    }
  })

  test('only ESRCH from the group probe lets a reap finish', async () => {
    const steps: Step[] = [
      { kind: 'spawn' },
      { kind: 'exit', code: 0, signal: null, oomKills: 0, closeNow: true },
      { kind: 'probesRefused' },
      { kind: 'closeChild' },
      { kind: 'advance', ms: 2100 },
      { kind: 'groupGone' },
      { kind: 'closeChild' },
      { kind: 'advance', ms: 100 },
    ]
    const [plan, chunks] = fixed(steps)
    for (const [name, Implementation] of implementations) {
      const world = await traced(Implementation, plan, SMALL_LIMITS, chunks)
      assert.deepEqual(
        settled(world.trace),
        [
          'app close 1 !! {"class":"ResearchReapPendingError","code":"research_reap_unconfirmed","message":"research_reap_unconfirmed"}',
          'app close 2 ok',
        ],
        name,
      )
    }
  })

  test('a null frame is read as null, then the next frame, then the end', async () => {
    const [plan, chunks] = fixed(
      [
        { kind: 'spawn' },
        { kind: 'stdout', chunk: 0 },
        { kind: 'exit', code: 0, signal: null, oomKills: 0, closeNow: true },
        { kind: 'groupGone' },
        { kind: 'next' },
        { kind: 'next' },
        { kind: 'next' },
      ],
      [text('null\n{"a":1}\n')],
    )
    for (const [name, Implementation] of implementations) {
      const world = await traced(Implementation, plan, SMALL_LIMITS, chunks)
      assert.deepEqual(
        settled(world.trace),
        ['app read 1 ok null', 'app read 2 ok {"a":1}', 'app read 3 eof'],
        name,
      )
    }
  })

  test('AgentChild reap deadline preserves fractional monotonic start (0.5 ms -> 2,000.5 ms)', async () => {
    const [plan, chunks] = fixed([
      { kind: 'spawn' },
      { kind: 'exit', code: 0, signal: null, oomKills: 0, closeNow: true },
      { kind: 'probesRefused' },
      { kind: 'closeChild' },
    ])
    const world = new World(plan)
    world.now = 1_000.5
    const restore = install(world)
    try {
      const child = new AgentChild(
        '/bin/cli',
        [],
        '/',
        {},
        world.controller.signal,
        plan.framing,
        SMALL_LIMITS,
        undefined,
        { tap: world.tap(), providerIsChild: false },
      )
      world.child = child
      for (const step of plan.steps) {
        await perform(world, plan, chunks, step)
        await settle()
      }
      // At 2,000.0 ms elapsed (world.now = 3,000.0 < 3,000.5): still pending.
      await world.advance(3_000)
      await settle()
      assert.strictEqual(
        settled(world.trace).some((entry) => entry.startsWith('app close 1')),
        false,
        `reap must not time out at 2,000.0 ms when started at 0.5 ms: ${world.trace.slice(-6).join('\n')}`,
      )
      // At 2,000.5 ms elapsed (world.now = 3,000.5): next tick crosses the deadline and rejects.
      await world.advance(3_020.5)
      await settle()
      assert.deepEqual(settled(world.trace), [
        'app close 1 !! {"class":"ResearchReapPendingError","code":"research_reap_unconfirmed","message":"research_reap_unconfirmed"}',
      ])
    } finally {
      restore()
    }
  })
})
