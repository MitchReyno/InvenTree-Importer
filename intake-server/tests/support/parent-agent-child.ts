// The parent's `AgentChild`, `src/agents/child.ts` at `c45d46ad`, kept verbatim except for its
// relative imports and what `refuseInvalidLine` reports, for
// `child-differential.functional.test.ts` to compare the lifecycle machine against. Otherwise
// never change it to match the new code.
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { strictJson } from '@invimport/contracts/json'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import type { ChildOutputTap, StdoutRefusal } from '../../src/agents/raw-output/raw-output.ts'

/** Per-line and per-turn ceilings on what a provider CLI may print. */
export interface ChildLimits {
  frameBytes: number
  outputBytes: number
  /** Parsed frames not yet read, so a stalled reader can't grow memory up to `outputBytes`. */
  queuedBytes: number
}

/** A session whose tool results carry no images prints short JSON lines. */
export const DEFAULT_LIMITS: ChildLimits = {
  frameBytes: 256 * 1024,
  outputBytes: 2 * 1024 * 1024,
  queuedBytes: 2 * 1024 * 1024,
}

/**
 * Claude Code in a VM tool session echoes every tool result, so one line can carry a delivered
 * image (at most 1.25 MiB, about 1.7 MB as base64) and a long session prints far more than 2 MiB
 * in all. The Claude adapter reads frames as they arrive and keeps none, so the per-turn figure
 * is a runaway guard, not a working limit. Codex reports image views by path and keeps the
 * default limits, since its adapter holds every notification until the turn ends.
 */
export const TOOL_SESSION_LIMITS: ChildLimits = {
  // One image echo is about 1.7 MB; parsing a line costs many times its size in memory.
  frameBytes: 4 * 1024 * 1024,
  outputBytes: 512 * 1024 * 1024,
  // A parsed frame takes many times its wire size in memory; this keeps a worker that waits
  // before reading well inside its 640 MiB container.
  queuedBytes: 8 * 1024 * 1024,
}
const MAX_STDERR_BYTES = 128 * 1024
/**
 * How long output the CLI wrote before a memory kill may still arrive after its exit. Bounded,
 * because a descendant holding the output open keeps it from closing until the app reaps it.
 */
const MEMORY_EXIT_DRAIN_MS = 200
const REAP_DEADLINE_MS = 2000

/** A session turn's raw output capture: where `AgentChild` reports what it reads and refuses. */
export interface ChildCapture {
  tap: ChildOutputTap
  /**
   * Whether the executable is the provider CLI itself, so its spawn proves the provider started.
   * A launch wrapper (`flock`) can spawn and then fail, so then only stdout proves it.
   */
  providerIsChild: boolean
}

/** Bounded JSON-lines transport. Raw stdout/stderr never reaches application logs or public errors. */
export class AgentChild {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly frames: unknown[] = []
  private readonly frameSizes: number[] = []
  private queuedBytes = 0
  private wake: (() => void) | undefined
  private failure: Error | undefined
  private ended = false
  private escalation: ReturnType<typeof setTimeout> | undefined
  private buffer = Buffer.alloc(0)
  private outputBytes = 0
  private errorBytes = 0
  /** Set before the app itself kills the child, so that kill is never read as the kernel's. */
  private killSent = false
  private exitedForMemory = false
  private memoryDrainDeadline: number | undefined
  private exitSeen = false
  private readonly oomKillsAtStart: number | undefined
  private readonly exit: Promise<void>

  constructor(
    executable: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    private readonly framing: 'lines' | 'json' = 'lines',
    private readonly limits: ChildLimits = DEFAULT_LIMITS,
    /** The container's out-of-memory kill count, for a child that runs inside a memory cgroup. */
    private readonly oomKills?: () => number | undefined,
    private readonly capture?: ChildCapture,
  ) {
    signal.throwIfAborted()
    this.oomKillsAtStart = oomKills?.()
    this.child = spawn(executable, args, { cwd, env, shell: false, detached: true, stdio: 'pipe' })
    if (capture?.providerIsChild) {
      this.child.once('spawn', () => this.tap((tap) => tap.providerStarted()))
    }

    const abort = () => this.reject('agent_cancelled')

    signal.addEventListener('abort', abort, { once: true })
    this.exit = new Promise((resolve) => {
      this.child.once('close', (code) => {
        signal.removeEventListener('abort', abort)
        if (this.framing === 'json' && this.buffer.length && !this.failure) {
          try {
            this.frames.push(
              strictJson(
                new TextDecoder('utf-8', { fatal: true }).decode(this.buffer),
                this.limits.frameBytes,
              ),
            )
            this.buffer = Buffer.alloc(0)
          } catch {
            this.failure = new NativeSessionError('agent_protocol_invalid')
          }
        }
        if (this.framing === 'lines' && this.buffer.length && !this.failure) {
          const unterminated = this.buffer.length
          this.tap((tap) => tap.stdoutUnterminated(unterminated))
        }
        this.ended = true
        this.recordExitFailure(code)
        this.wake?.()
        resolve()
      })
    })
    // The CLI's own exit, which precedes 'close': a descendant holding its output open is reaped
    // later, and the app's kill of that descendant must not hide how the CLI itself ended.
    this.child.once('exit', (code, exitSignal) => {
      this.exitSeen = true
      this.exitedForMemory = this.killedByKernelForMemory(exitSignal)
      if (exitSignal || code !== 0) {
        // A failed exit can end the CLI partway through writing a secret, whatever the cause.
        this.tap((tap) => tap.endedEarly())
      }
      if (this.exitedForMemory) {
        // A waiting read ends once the output drains or the drain time passes, whichever is
        // first; 'close' may wait on a descendant until the app reaps it.
        this.memoryDrainDeadline = performance.now() + MEMORY_EXIT_DRAIN_MS
        this.wakeAfterMemoryDrain()
      }
    })
    this.child.once('error', () => this.reject('agent_process_unavailable'))
    this.child.stdin.on('error', () => this.reject('agent_input_closed'))
    this.child.stdout.on('data', (bytes: Buffer) => this.receive(bytes))
    this.child.stderr.on('data', (bytes: Buffer) => {
      if (this.memoryDrainOver()) {
        this.tap((tap) => tap.stderrChunk(bytes, false))
        return
      }
      this.errorBytes += bytes.length
      if (this.errorBytes > MAX_STDERR_BYTES) {
        this.tap((tap) => tap.stderrChunk(bytes, false))
        this.reject('agent_output_capacity')
        return
      }
      const accepted = !this.failure
      this.tap((tap) => tap.stderrChunk(bytes, accepted))
    })
  }

  /**
   * Whether the child ended by a SIGKILL the app didn't send while its container counted a new
   * out-of-memory kill. The count is the container's, so this is strong evidence, not proof, that
   * the kernel chose this process.
   */
  get killedForMemory() {
    return this.exitedForMemory
  }

  /**
   * Wakes a waiting read once the drain time has passed. Timers run on a coarser clock and can
   * fire just before the deadline, so an early one waits again for the rest.
   */
  private wakeAfterMemoryDrain() {
    const remaining = (this.memoryDrainDeadline ?? 0) - performance.now()
    if (this.failure) {
      return
    }
    if (remaining <= 0 || this.ended) {
      this.wake?.()
      return
    }
    setTimeout(() => this.wakeAfterMemoryDrain(), Math.ceil(remaining)).unref()
  }

  /**
   * Whether a memory exit's drain time has passed, by the clock rather than its timer, so output
   * dispatched before an overdue timer is still cut off.
   */
  private memoryDrainOver() {
    return this.memoryDrainDeadline !== undefined && performance.now() >= this.memoryDrainDeadline
  }

  /** Whether the CLI itself has exited, though its output may still be draining. */
  get exited() {
    return this.exitSeen
  }

  private killedByKernelForMemory(exitSignal: NodeJS.Signals | null) {
    const killedFromOutside = exitSignal === 'SIGKILL' && !this.killSent
    if (!killedFromOutside || this.oomKillsAtStart === undefined) {
      return false
    }
    const oomKillsNow = this.oomKills?.()
    return oomKillsNow !== undefined && oomKillsNow > this.oomKillsAtStart
  }

  /**
   * A write that failed because the CLI had died reports why it died. A memory kill with no
   * earlier failure stays out of `failure`, so `next()` reads the completed frames first.
   */
  private recordExitFailure(code: number | null) {
    if (code === 0) {
      return
    }
    const inputClosedByExit =
      this.failure instanceof NativeSessionError && this.failure.code === 'agent_input_closed'
    if (this.exitedForMemory && inputClosedByExit) {
      this.failure = new NativeSessionError('agent_memory_exhausted')
      return
    }
    if (!this.exitedForMemory) {
      this.failure ??= new NativeSessionError('agent_process_failed')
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

  /** Refuses stdout: the refused bytes and the rest of the buffered chunk are reported first. */
  private refuseOutput(code: string, refusedBytes: number, reason: StdoutRefusal) {
    this.tap((tap) => tap.stdoutRefused(refusedBytes, reason))
    this.buffer = Buffer.alloc(0)
    this.reject(code)
  }

  /** Refuses a malformed line with the rest of the buffered chunk, reported first. */
  private refuseInvalidLine(bytes: number) {
    const rest = this.buffer.length
    this.tap((tap) => tap.stdoutInvalidLine(bytes, rest))
    this.buffer = Buffer.alloc(0)
    this.reject('agent_protocol_invalid')
  }

  private reject(code: string) {
    if (this.buffer.length) {
      const partial = this.buffer.length
      this.tap((tap) => tap.stdoutPartialLine(partial))
    }
    this.tap((tap) => tap.endedEarly())
    this.failure ??= new NativeSessionError(code)
    // Nothing more is read after a failure, so release what is held now.
    this.buffer = Buffer.alloc(0)
    this.frames.length = 0
    this.frameSizes.length = 0
    this.queuedBytes = 0
    this.stop()
    // Escalation must not depend on the caller leaving a backpressured stdin write.
    this.escalation ??= setTimeout(() => {
      if (this.child.pid && this.groupAlive()) {
        try {
          this.killSent = true
          process.kill(-this.child.pid, 'SIGKILL')
        } catch {
          /* Reap checks absence. */
        }
      }
    }, 250)
    this.wake?.()
  }

  private receive(bytes: Buffer) {
    // A failed child is being stopped, and a drained memory exit has its result; whatever
    // either still prints is discarded.
    if (this.failure || this.memoryDrainOver()) {
      this.tap((tap) => tap.stdoutDiscarded(bytes.length))
      return
    }
    this.tap((tap) => tap.stdoutChunk(bytes.length))
    this.outputBytes += bytes.length
    if (this.outputBytes > this.limits.outputBytes) {
      this.tap((tap) => tap.stdoutRefused(bytes.length, 'output limit'))
      this.reject('agent_output_capacity')
      return
    }
    this.buffer = Buffer.concat([this.buffer, bytes])
    if (this.framing === 'json') {
      return
    }
    let newline: number
    while ((newline = this.buffer.indexOf(10)) !== -1) {
      const frame = this.buffer.subarray(0, newline)
      this.buffer = this.buffer.subarray(newline + 1)
      if (frame.length > this.limits.frameBytes) {
        this.refuseOutput(
          'agent_frame_capacity',
          frame.length + 1 + this.buffer.length,
          'frame limit',
        )
        return
      }
      if (!frame.length) {
        continue
      }
      // Decoding, the queue check and parsing keep their order, so each refusal keeps its code.
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(frame)
      } catch {
        this.refuseInvalidLine(frame.length)
        return
      }
      if (this.queuedBytes + frame.length > this.limits.queuedBytes) {
        this.refuseOutput(
          'agent_output_capacity',
          frame.length + 1 + this.buffer.length,
          'queue limit',
        )
        return
      }
      let parsed: unknown
      try {
        parsed = strictJson(text, this.limits.frameBytes)
      } catch {
        this.refuseInvalidLine(frame.length)
        return
      }
      this.tap((tap) => tap.stdoutLine(frame, parsed))
      this.frames.push(parsed)
      this.frameSizes.push(frame.length)
      this.queuedBytes += frame.length
    }
    if (this.buffer.length > this.limits.frameBytes) {
      this.refuseOutput('agent_frame_capacity', this.buffer.length, 'frame limit')
    }
    this.wake?.()
  }

  async send(frame: unknown) {
    // A send refused because the turn already failed reports that failure, not a closed input.
    if (this.failure) {
      throw this.failure
    }
    if (this.ended || this.exitedForMemory) {
      throw new NativeSessionError('agent_input_closed')
    }
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(JSON.stringify(frame) + '\n', (error) =>
        error ? reject(new NativeSessionError('agent_input_closed')) : resolve(),
      )
    })
  }

  endInput() {
    this.child.stdin.end()
  }

  async next(): Promise<unknown | undefined> {
    while (true) {
      if (this.failure) {
        throw this.failure
      }
      if (this.frames.length) {
        this.queuedBytes -= this.frameSizes.shift() ?? 0
        return this.frames.shift()
      }
      // Frames the CLI completed before the kernel killed it are read first.
      const outputDrained = this.ended || this.memoryDrainOver()
      if (this.exitedForMemory && outputDrained) {
        throw new NativeSessionError('agent_memory_exhausted')
      }
      if (this.ended) {
        if (this.buffer.length) {
          throw new NativeSessionError('agent_truncated_frame')
        }
        return undefined
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
      this.wake = undefined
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

  private stop() {
    if (this.child.pid) {
      try {
        process.kill(-this.child.pid, 'SIGTERM')
      } catch {
        /* Reap still checks group absence. */
      }
    }
  }

  async close() {
    if (!this.ended) {
      // Stopping a child that is still writing may cut its output partway through a secret.
      this.tap((tap) => tap.endedEarly())
    }
    this.stop()
    const deadline = Date.now() + REAP_DEADLINE_MS
    const forceAt = Date.now() + 250
    while (!this.ended || this.groupAlive()) {
      if (Date.now() >= forceAt && this.child.pid) {
        try {
          this.killSent = true
          process.kill(-this.child.pid, 'SIGKILL')
        } catch {
          /* Absence is checked below. */
        }
      }
      if (Date.now() >= deadline) {
        throw new ResearchReapPendingError()
      }
      await delay(20)
    }
    clearTimeout(this.escalation)
    await this.exit
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new NativeSessionError('agent_protocol_invalid')
  }
  return value as Record<string, unknown>
}
