import { clock, sleep } from '#/time/clock.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import {
  initialLifecycle,
  needsOomSample,
  readStep,
  sendCheck,
  transition,
  type ChildEffect,
  type ChildEvent,
  type ChildLifecycle,
  type ChildLimits,
} from './child-lifecycle.ts'
import type { ChildOutputTap } from '#/agents/raw-output/raw-output.ts'

export type { ChildLimits } from './child-lifecycle.ts'

/** A session whose tool results carry no images prints short JSON lines. */
export const DEFAULT_LIMITS: ChildLimits = {
  frameBytes: 256 * 1024,
  outputBytes: 2 * 1024 * 1024,
  queuedBytes: 2 * 1024 * 1024,
}

/**
 * A CLI that is given images inline repeats each tool result in its output, so one line can carry a
 * delivered image (at most 1.25 MiB, about 1.7 MB as base64) and a long session prints far more
 * than 2 MiB in all. The adapters keep no such frame, so the per-turn figure is a runaway guard,
 * not a working limit.
 */
export const TOOL_SESSION_LIMITS: ChildLimits = {
  // One image echo is about 1.7 MB; parsing a line costs many times its size in memory.
  frameBytes: 4 * 1024 * 1024,
  outputBytes: 512 * 1024 * 1024,
  // A parsed frame takes many times its wire size in memory; this keeps a worker that waits
  // before reading well inside its 640 MiB container.
  queuedBytes: 8 * 1024 * 1024,
}

/**
 * On the host a question preview comes inline too: up to 6 MiB of images in one result
 * (`FIGURE_PREVIEW_MAX_BYTES`), 8 MiB as base64. No container bounds the worker's memory there.
 */
export const HOST_SESSION_LIMITS: ChildLimits = {
  ...TOOL_SESSION_LIMITS,
  frameBytes: 12 * 1024 * 1024,
  queuedBytes: 24 * 1024 * 1024,
}
const REAP_DEADLINE_MS = 2000
const ESCALATION_MS = 250
const REAP_TICK_MS = 20

/** A session turn's raw output capture: where `AgentChild` reports what it reads and refuses. */
export interface ChildCapture {
  tap: ChildOutputTap
  /**
   * Whether the executable is the provider CLI itself, so its spawn proves the provider started.
   * A launch wrapper (`flock`) can spawn and then fail, so then only stdout proves it.
   */
  providerIsChild: boolean
}

export interface SendOptions {
  /**
   * What a write the CLI refuses means: `fail` (the default) fails the turn as soon as the input
   * reports it; `awaitExit` keeps reading, and the CLI's exit decides how the turn ends.
   */
  onRefusal?: 'fail' | 'awaitExit'
}

/** Parsed frames waiting for the reader, with the bytes they hold against the queue limit. */
class FrameQueue {
  private readonly frames: unknown[] = []
  private readonly sizes: number[] = []
  bytes = 0

  get length() {
    return this.frames.length
  }

  push(frame: unknown, bytes: number) {
    this.frames.push(frame)
    this.sizes.push(bytes)
    this.bytes += bytes
  }

  shift() {
    this.bytes -= this.sizes.shift() ?? 0
    return this.frames.shift()
  }

  clear() {
    this.frames.length = 0
    this.sizes.length = 0
    this.bytes = 0
  }
}

/**
 * Bounded JSON-lines transport. Raw stdout/stderr never reaches application logs or public errors;
 * only a session turn's capture keeps a bounded, redacted copy, for its raw output record.
 *
 * The interpreter of `child-lifecycle.ts`: each process, stream, timer and app event is stamped
 * with `clock.now()` and applied by `transition`, the next state is stored, and only then
 * are its effects run, in order.
 */
export class AgentChild {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly queue = new FrameQueue()
  private lifecycle: ChildLifecycle
  private wake: (() => void) | undefined
  private escalation: (() => void) | undefined
  /** Writes in flight that wait for the exit if refused. */
  private waitingWrites = 0
  private readonly exit: Promise<void>

  constructor(
    executable: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    framing: 'lines' | 'json' = 'lines',
    limits: ChildLimits = DEFAULT_LIMITS,
    /** The container's out-of-memory kill count, for a child that runs inside a memory cgroup. */
    private readonly oomKills?: () => number | undefined,
    private readonly capture?: ChildCapture,
  ) {
    signal.throwIfAborted()
    this.lifecycle = initialLifecycle({ framing, limits, oomKillsAtStart: oomKills?.() })
    this.child = spawn(executable, args, { cwd, env, shell: false, detached: true, stdio: 'pipe' })
    if (capture?.providerIsChild) {
      this.child.once('spawn', () => this.apply({ kind: 'spawned' }))
    }

    const abort = () => this.apply({ kind: 'abort' })

    signal.addEventListener('abort', abort, { once: true })
    this.exit = new Promise((resolve) => {
      this.child.once('close', (code) => {
        signal.removeEventListener('abort', abort)
        this.apply({ kind: 'close', code })
        resolve()
      })
    })
    // The CLI's own exit, which precedes 'close'. Its out-of-memory count is sampled here, not
    // at 'close', which may wait on a descendant until the app reaps it.
    this.child.once('exit', (code, exitSignal) => {
      const oomKills = needsOomSample(this.lifecycle, exitSignal) ? this.oomKills?.() : undefined
      this.apply({ kind: 'exit', code, signal: exitSignal, oomKills })
    })
    this.child.once('error', () => this.apply({ kind: 'spawnError' }))
    this.child.stdin.on('error', () =>
      this.apply({ kind: this.waitingWrites > 0 ? 'inputRefused' : 'inputError' }),
    )
    this.child.stdout.on('data', (bytes: Buffer) => this.apply({ kind: 'stdout', bytes }))
    this.child.stderr.on('data', (chunk: Buffer) => this.apply({ kind: 'stderr', chunk }))
  }

  /**
   * Whether the child ended by a SIGKILL the app didn't send while its container counted a new
   * out-of-memory kill. The count is the container's, so this is strong evidence, not proof, that
   * the kernel chose this process.
   */
  get killedForMemory() {
    return this.lifecycle.process.kind === 'exited' && this.lifecycle.process.forMemory
  }

  /** Whether the CLI itself has exited, though its output may still be draining. */
  get exited() {
    return this.lifecycle.process.kind === 'exited'
  }

  /** The child's recorded failure now, which a read or send would report; read-only. */
  get failure(): NativeSessionError | undefined {
    return this.lifecycle.failure
  }

  /**
   * Applies one event: the next state is stored before any of its effects runs. A follow-up, the
   * last effect of its result, is applied next in the same loop with a fresh clock reading, so a
   * chunk of many lines does not deepen the stack.
   */
  private apply(event: ChildEvent) {
    let next: ChildEvent | undefined = event
    while (next) {
      const result = transition(this.lifecycle, next, clock.now())
      this.lifecycle = result.state
      next = undefined
      for (const effect of result.effects) {
        next = this.run(effect)
      }
    }
  }

  /** Runs one effect, and returns the event a follow-up effect applies next. */
  private run(effect: ChildEffect): ChildEvent | undefined {
    switch (effect.kind) {
      case 'recordStarted':
        this.tap((tap) => tap.providerStarted())
        return
      case 'recordRead':
        this.tap((tap) => tap.stdoutChunk(effect.bytes))
        return
      case 'recordDiscarded':
        this.tap((tap) => tap.stdoutDiscarded(effect.bytes))
        return
      case 'recordAccepted':
        this.tap((tap) => tap.stdoutLine(effect.line, effect.frame))
        return
      case 'recordInvalidLine':
        this.tap((tap) => tap.stdoutInvalidLine(effect.bytes, effect.restBytes))
        return
      case 'recordRefused':
        this.tap((tap) => tap.stdoutRefused(effect.bytes, effect.reason))
        return
      case 'recordPartialLine':
        this.tap((tap) => tap.stdoutPartialLine(effect.bytes))
        return
      case 'recordUnterminated':
        this.tap((tap) => tap.stdoutUnterminated(effect.bytes))
        return
      case 'recordStderr':
        this.tap((tap) => tap.stderrChunk(effect.chunk, effect.accepted))
        return
      case 'recordEndedEarly':
        this.tap((tap) => tap.endedEarly())
        return
      case 'enqueue':
        this.queue.push(effect.frame, effect.bytes)
        return
      case 'discardQueued':
        this.queue.clear()
        return
      case 'terminateGroup':
        this.signalGroup('SIGTERM')
        return
      case 'armEscalation':
        this.escalation = clock.after(ESCALATION_MS, () =>
          this.apply({ kind: 'escalationDue', groupAlive: this.groupAlive() }),
        )
        return
      case 'killGroup':
        this.signalGroup('SIGKILL')
        return
      case 'armDrainWake':
        clock.after(effect.ms, () => this.apply({ kind: 'drainWake' }), { unref: true })
        return
      case 'armInputWait':
        clock.after(effect.ms, () => this.apply({ kind: 'inputWait' }), { unref: true })
        return
      case 'wake':
        this.wake?.()
        return
      case 'followUp':
        return effect.event
      case 'takeLine':
        return { kind: 'stdoutLine', queuedBytes: this.queue.bytes }
    }
  }

  /**
   * Reports to the capture, if there is one. The recorder guards its own work; nothing it throws
   * may reach the turn.
   */
  private tap(report: (tap: ChildOutputTap) => void) {
    if (!this.capture) {
      return
    }
    try {
      report(this.capture.tap)
    } catch {
      /* Capture never changes the turn. */
    }
  }

  async send(frame: unknown, { onRefusal = 'fail' }: SendOptions = {}) {
    const refusal = sendCheck(this.lifecycle)
    if (refusal) {
      throw refusal
    }
    const waits = onRefusal === 'awaitExit'
    if (waits) {
      this.waitingWrites += 1
    }
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(JSON.stringify(frame) + '\n', (error) => {
        if (waits) {
          this.waitingWrites -= 1
        }
        if (!error) {
          resolve()
          return
        }
        if (waits) {
          // Before the caller hears of it, and before the input's own `error` event.
          this.apply({ kind: 'inputRefused' })
        }
        reject(new NativeSessionError('agent_input_closed'))
      })
    })
  }

  endInput() {
    this.child.stdin.end()
  }

  async next(): Promise<unknown | undefined> {
    while (true) {
      const step = readStep(this.lifecycle, this.queue.length > 0, clock.now())
      switch (step.kind) {
        case 'failure':
          throw step.error
        case 'frame':
          return this.queue.shift()
        case 'end':
          return undefined
        case 'wait':
          await new Promise<void>((resolve) => {
            this.wake = resolve
          })
          this.wake = undefined
      }
    }
  }

  private groupAlive() {
    if (!this.child.pid) {
      return false
    }
    try {
      process.kill(-this.child.pid, 0)
      return true
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
        return false
      }
      return true
    }
  }

  private signalGroup(signal: 'SIGTERM' | 'SIGKILL') {
    if (!this.child.pid) {
      return
    }
    try {
      process.kill(-this.child.pid, signal)
    } catch {
      /* Reap still checks group absence. */
    }
  }

  /**
   * Stops the group and reaps it: SIGKILL every tick from 250 ms on, until the output has closed
   * and the group is gone, or `ResearchReapPendingError` at the 2 s deadline.
   */
  async close() {
    this.apply({ kind: 'closeRequested' })
    const started = clock.now()
    const deadline = started + REAP_DEADLINE_MS
    const forceAt = started + ESCALATION_MS
    while (this.lifecycle.output.kind !== 'closed' || this.groupAlive()) {
      const force = clock.now() >= forceAt && this.child.pid !== undefined
      this.apply({ kind: 'reapTick', force })
      if (clock.now() >= deadline) {
        throw new ResearchReapPendingError()
      }
      await sleep(REAP_TICK_MS)
    }
    this.escalation?.()
    await this.exit
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeSessionError('agent_protocol_invalid')
  }
  return value as Record<string, unknown>
}
