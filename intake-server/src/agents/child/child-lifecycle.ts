import { strictJson } from '@invimport/contracts/json'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import type { StdoutRefusal } from '#/agents/raw-output/raw-output.ts'

/**
 * The lifecycle of one provider CLI process group as `AgentChild` sees it: one pure transition
 * function decides, for each process, stream, timer and app event, the next state and the effects
 * to run in order. `AgentChild` stamps each event with the clock, stores the state and runs the
 * effects; nothing here touches a process, a stream or a timer.
 */

/** Per-line and per-turn ceilings on what a provider CLI may print. */
export interface ChildLimits {
  frameBytes: number
  outputBytes: number
  /** Parsed frames not yet read, so a stalled reader can't grow memory up to `outputBytes`. */
  queuedBytes: number
}

export type ChildFraming = 'lines' | 'json'

/**
 * How long output the CLI wrote before a memory kill may still arrive after its exit. Bounded,
 * because a descendant holding the output open keeps it from closing until the app reaps it.
 */
export const MEMORY_EXIT_DRAIN_MS = 200
export const MAX_STDERR_BYTES = 128 * 1024

/**
 * How long a CLI that refused a waiting write may keep running. One that closes its input is
 * normally exiting; one that only closed it could otherwise hold the turn to its deadline.
 */
export const INPUT_REFUSED_EXIT_WAIT_MS = 1000

/** Whether the CLI itself is running, and whether its exit was a memory kill. */
export type ProcessState = { kind: 'running' } | { kind: 'exited'; forMemory: boolean }

/**
 * Whether the CLI's output can still arrive: `draining` only after a memory exit, until its
 * deadline by the clock; `closed` once Node reports every stream closed.
 */
export type OutputState =
  | { kind: 'open' }
  | { kind: 'draining'; deadline: number }
  | { kind: 'closed'; code: number | null }

/**
 * Whether the CLI still takes input: `refused` once it refused a write that waits for its exit,
 * which it has until the deadline to make. Never reopened.
 */
export type InputState = { kind: 'open' } | { kind: 'refused'; exitDeadline: number }

/** Stdout and stderr accounting: the unterminated rest of stdout and the bytes counted so far. */
export interface StreamState {
  buffer: Buffer
  outputBytes: number
  errorBytes: number
}

export interface ChildLifecycle {
  readonly config: { framing: ChildFraming; limits: ChildLimits }
  process: ProcessState
  output: OutputState
  input: InputState
  /** The first failure; later ones never replace it, except a memory exit at the close. */
  failure: NativeSessionError | undefined
  /** A failure has stopped the group and armed the escalation, which is armed once. */
  stopping: boolean
  /** Set before the app itself kills the group, so that kill is never read as the kernel's. */
  killSent: boolean
  /** The container's out-of-memory kill count when the CLI started, if it runs in one. */
  oomKillsAtStart: number | undefined
  stream: StreamState
}

export type ChildEvent =
  /** The provider CLI itself was spawned (only when `AgentChild` runs it directly). */
  | { kind: 'spawned' }
  | { kind: 'spawnError' }
  /**
   * The CLI's own exit, which precedes `close`. `oomKills` is the count the interpreter sampled at
   * this moment, only when `needsOomSample` said so.
   */
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null; oomKills?: number }
  | { kind: 'close'; code: number | null }
  /** The close's report of an unterminated line has run: the output is closed. */
  | { kind: 'outputClosed'; code: number | null }
  | { kind: 'stdout'; bytes: Buffer }
  /** The chunk's report has run: it is counted, then refused or buffered. */
  | { kind: 'stdoutCounted'; bytes: Buffer }
  /** The next whole buffered stdout line is taken, with the bytes of the frames queued now. */
  | { kind: 'stdoutLine'; queuedBytes: number }
  | { kind: 'stderr'; chunk: Buffer }
  /**
   * A refusal's report has run: the turn fails with `code`, after dropping the buffered rest when
   * the refused bytes included it.
   */
  | { kind: 'reject'; code: string; dropBuffer: boolean }
  /** A failure's reports have run: it is stored, and what it holds is released. */
  | { kind: 'rejected'; code: string }
  /** The input stream's `error` event: a write the CLI refused, which fails the turn. */
  | { kind: 'inputError' }
  /**
   * The CLI refused a write that waits for its exit, as the write's callback or the input's
   * `error` event reports it, whichever comes first. The other then changes nothing.
   */
  | { kind: 'inputRefused' }
  /** The timer of a refused write's wait for the exit ran. */
  | { kind: 'inputWait' }
  | { kind: 'abort' }
  /**
   * A memory exit's drain starts, once the exit's own effects have run: the deadline is taken
   * from this event's clock reading.
   */
  | { kind: 'drainStarted' }
  /** The memory drain's wake check: once as the drain starts, then each time its timer runs. */
  | { kind: 'drainWake' }
  /** The escalation timer ran, with whether the group was still there then. */
  | { kind: 'escalationDue'; groupAlive: boolean }
  /** `close()` was called. */
  | { kind: 'closeRequested' }
  /** One tick of `close()`'s reap loop, with whether it is time to kill. */
  | { kind: 'reapTick'; force: boolean }

export type ChildEffect =
  | { kind: 'recordStarted' }
  /** A stdout chunk counted before anything else is decided about it. */
  | { kind: 'recordRead'; bytes: number }
  | { kind: 'recordDiscarded'; bytes: number }
  | { kind: 'recordAccepted'; line: Buffer; frame: unknown }
  | { kind: 'recordInvalidLine'; bytes: number; restBytes: number }
  | { kind: 'recordRefused'; bytes: number; reason: StdoutRefusal }
  /** Emitted before `discardQueued`, while the partial line is still known. */
  | { kind: 'recordPartialLine'; bytes: number }
  | { kind: 'recordUnterminated'; bytes: number }
  | { kind: 'recordStderr'; chunk: Buffer; accepted: boolean }
  | { kind: 'recordEndedEarly' }
  | { kind: 'enqueue'; frame: unknown; bytes: number }
  | { kind: 'discardQueued' }
  /** SIGTERM to the group. */
  | { kind: 'terminateGroup' }
  /** SIGKILL to the group 250 ms later, if it is still there. */
  | { kind: 'armEscalation' }
  /** SIGKILL to the group now; every result that emits it has `killSent` set. */
  | { kind: 'killGroup' }
  | { kind: 'armDrainWake'; ms: number }
  | { kind: 'armInputWait'; ms: number }
  | { kind: 'wake' }
  /**
   * Takes the next buffered stdout line, after every effect before it has run: the interpreter
   * applies `stdoutLine` with its queue's bytes. Always the last effect of its result.
   */
  | { kind: 'takeLine' }
  /**
   * Applies `event` next, with a fresh clock reading, after every effect before it has run. Always
   * the last effect of its result.
   */
  | { kind: 'followUp'; event: ChildEvent }

export interface ChildTransition {
  state: ChildLifecycle
  effects: ChildEffect[]
}

export function initialLifecycle(options: {
  framing: ChildFraming
  limits: ChildLimits
  oomKillsAtStart: number | undefined
}): ChildLifecycle {
  return {
    config: { framing: options.framing, limits: options.limits },
    process: { kind: 'running' },
    output: { kind: 'open' },
    input: { kind: 'open' },
    failure: undefined,
    stopping: false,
    killSent: false,
    oomKillsAtStart: options.oomKillsAtStart,
    stream: { buffer: Buffer.alloc(0), outputBytes: 0, errorBytes: 0 },
  }
}

/**
 * Whether the CLI's exit needs the container's out-of-memory count: a SIGKILL the app didn't send,
 * with a count at start to compare against.
 */
export function needsOomSample(state: ChildLifecycle, signal: NodeJS.Signals | null) {
  // TODO(#514): an escalation that fires before an outside kill's exit is handled hides the kill.
  const killedFromOutside = signal === 'SIGKILL' && !state.killSent
  return killedFromOutside && state.oomKillsAtStart !== undefined
}

/**
 * Whether a memory exit's drain time has passed, by the clock rather than its timer, so output
 * dispatched before an overdue timer is still cut off.
 */
function drainOver(state: ChildLifecycle, now: number) {
  return state.output.kind === 'draining' && now >= state.output.deadline
}

export function transition(state: ChildLifecycle, event: ChildEvent, now: number): ChildTransition {
  switch (event.kind) {
    case 'spawned':
      return { state, effects: [{ kind: 'recordStarted' }] }
    case 'spawnError':
      return fail(state, 'agent_process_unavailable')
    case 'inputError':
      if (state.input.kind === 'refused') {
        return { state, effects: [] }
      }
      return fail(state, 'agent_input_closed')
    case 'inputRefused':
      return inputRefused(state, now)
    case 'inputWait':
      return inputWait(state, now)
    case 'abort':
      // `close` removes the abort listener: a cancellation after it changes nothing.
      if (state.output.kind === 'closed') {
        return { state, effects: [] }
      }
      return fail(state, 'agent_cancelled')
    case 'exit':
      return exited(state, event)
    case 'close':
      return closing(state, event.code)
    case 'outputClosed':
      return closed(state, event.code)
    case 'stdout':
      return received(state, event.bytes, now)
    case 'stdoutCounted':
      return counted(state, event.bytes)
    case 'stdoutLine':
      return lineTaken(state, event.queuedBytes)
    case 'stderr':
      return receivedError(state, event.chunk, now)
    case 'reject':
      return fail(
        event.dropBuffer
          ? { ...state, stream: { ...state.stream, buffer: Buffer.alloc(0) } }
          : state,
        event.code,
      )
    case 'rejected':
      return rejected(state, event.code)
    case 'drainStarted':
      return drainStarted(state, now)
    case 'drainWake':
      return { state, effects: drainWake(state, now) }
    case 'escalationDue':
      return event.groupAlive ? killed(state) : { state, effects: [] }
    case 'closeRequested': {
      const effects: ChildEffect[] = []
      if (state.output.kind !== 'closed') {
        // Stopping a child that is still writing may cut its output partway through a secret.
        effects.push({ kind: 'recordEndedEarly' })
      }
      effects.push({ kind: 'terminateGroup' })
      return { state, effects }
    }
    case 'reapTick':
      return event.force ? killed(state) : { state, effects: [] }
  }
}

function killed(state: ChildLifecycle): ChildTransition {
  return { state: { ...state, killSent: true }, effects: [{ kind: 'killGroup' }] }
}

/**
 * A failure is reported first, partial line and all, with nothing changed yet: a report that
 * cancels or reads sees the turn as it was. Then `rejected` stores it.
 */
function fail(state: ChildLifecycle, code: string): ChildTransition {
  const effects: ChildEffect[] = []
  if (state.stream.buffer.length) {
    effects.push({ kind: 'recordPartialLine', bytes: state.stream.buffer.length })
  }
  effects.push({ kind: 'recordEndedEarly' })
  effects.push({ kind: 'followUp', event: { kind: 'rejected', code } })
  return { state, effects }
}

/**
 * The first failure wins. Nothing more is read after one, so the queue and the partial line are
 * released, the group is stopped, and the escalation is armed once: it must not depend on the
 * caller leaving a backpressured input write.
 */
function rejected(state: ChildLifecycle, code: string): ChildTransition {
  const effects: ChildEffect[] = [{ kind: 'discardQueued' }, { kind: 'terminateGroup' }]
  if (!state.stopping) {
    effects.push({ kind: 'armEscalation' })
  }
  effects.push({ kind: 'wake' })
  return {
    state: {
      ...state,
      failure: state.failure ?? new NativeSessionError(code),
      stopping: true,
      stream: { ...state.stream, buffer: Buffer.alloc(0) },
    },
    effects,
  }
}

/**
 * The CLI's own exit: a descendant holding its output open is reaped later, and the app's kill of
 * that descendant must not hide how the CLI itself ended. A memory exit starts the drain.
 */
function exited(
  state: ChildLifecycle,
  event: Extract<ChildEvent, { kind: 'exit' }>,
): ChildTransition {
  const sampled = needsOomSample(state, event.signal) ? event.oomKills : undefined
  const forMemory =
    sampled !== undefined && state.oomKillsAtStart !== undefined && sampled > state.oomKillsAtStart
  const effects: ChildEffect[] = []
  if (event.signal || event.code !== 0) {
    // A failed exit can end the CLI partway through writing a secret, whatever the cause.
    effects.push({ kind: 'recordEndedEarly' })
  }
  if (forMemory) {
    // The drain is timed from after the early end is recorded, as its own event.
    effects.push({ kind: 'followUp', event: { kind: 'drainStarted' } })
  }
  return { state: { ...state, process: { kind: 'exited', forMemory } }, effects }
}

/**
 * The drain lasts 200 ms by the clock from here. Its first wake check reads the clock again, as a
 * follow-up of its own.
 */
function drainStarted(state: ChildLifecycle, now: number): ChildTransition {
  const forMemory = state.process.kind === 'exited' && state.process.forMemory
  const output: OutputState =
    forMemory && state.output.kind === 'open'
      ? { kind: 'draining', deadline: now + MEMORY_EXIT_DRAIN_MS }
      : state.output
  return {
    state: { ...state, output },
    effects: [{ kind: 'followUp', event: { kind: 'drainWake' } }],
  }
}

/**
 * Wakes a waiting read once the drain time has passed. Timers run on a coarser clock and can fire
 * just before the deadline, so an early one waits again for the rest.
 */
function drainWake(state: ChildLifecycle, now: number): ChildEffect[] {
  if (state.failure) {
    return []
  }
  const deadline = state.output.kind === 'draining' ? state.output.deadline : 0
  const remaining = deadline - now
  if (remaining <= 0 || state.output.kind === 'closed') {
    return [{ kind: 'wake' }]
  }
  return [{ kind: 'armDrainWake', ms: Math.ceil(remaining) }]
}

/**
 * A refused write that waits is no failure: the output is still read, and the exit decides how the
 * turn ends. The wait is only for a CLI still running with no failure of its own.
 */
function inputRefused(state: ChildLifecycle, now: number): ChildTransition {
  if (state.input.kind === 'refused') {
    return { state, effects: [] }
  }
  const input: InputState = { kind: 'refused', exitDeadline: now + INPUT_REFUSED_EXIT_WAIT_MS }
  return {
    state: { ...state, input },
    effects: awaitsExit(state) ? [{ kind: 'armInputWait', ms: INPUT_REFUSED_EXIT_WAIT_MS }] : [],
  }
}

/**
 * Fails the turn when the CLI is still running past its deadline. As with the drain, a timer that
 * fires early waits again for the rest.
 */
function inputWait(state: ChildLifecycle, now: number): ChildTransition {
  if (state.input.kind !== 'refused' || !awaitsExit(state)) {
    return { state, effects: [] }
  }
  const remaining = state.input.exitDeadline - now
  if (remaining > 0) {
    return { state, effects: [{ kind: 'armInputWait', ms: Math.ceil(remaining) }] }
  }
  return fail(state, 'agent_input_closed')
}

function awaitsExit(state: ChildLifecycle) {
  return state.process.kind === 'running' && !state.failure
}

/**
 * Every stream has closed. A `json` body is parsed now, and an unterminated line is reported while
 * the output still counts as open; `outputClosed` then follows.
 */
function closing(state: ChildLifecycle, code: number | null): ChildTransition {
  const { framing, limits } = state.config
  const { buffer } = state.stream
  const settle: ChildEffect = { kind: 'followUp', event: { kind: 'outputClosed', code } }
  if (framing === 'json' && buffer.length && !state.failure) {
    try {
      const frame = strictJson(decodeUtf8(buffer), limits.frameBytes)
      return {
        state: { ...state, stream: { ...state.stream, buffer: Buffer.alloc(0) } },
        effects: [{ kind: 'enqueue', frame, bytes: 0 }, settle],
      }
    } catch {
      return {
        state: { ...state, failure: new NativeSessionError('agent_protocol_invalid') },
        effects: [settle],
      }
    }
  }
  if (framing === 'lines' && buffer.length && !state.failure) {
    return { state, effects: [{ kind: 'recordUnterminated', bytes: buffer.length }, settle] }
  }
  return { state, effects: [settle] }
}

/** The output is closed, and the exit code decides the failure. */
function closed(state: ChildLifecycle, code: number | null): ChildTransition {
  const forMemory = state.process.kind === 'exited' && state.process.forMemory
  return {
    state: {
      ...state,
      output: { kind: 'closed', code },
      failure: exitFailure(state.failure, forMemory, code),
    },
    effects: [{ kind: 'wake' }],
  }
}

/**
 * A write that failed because the CLI had died reports why it died. A memory kill with no earlier
 * failure stays out of `failure`, so a read takes the completed frames first.
 */
function exitFailure(
  failure: NativeSessionError | undefined,
  forMemory: boolean,
  code: number | null,
): NativeSessionError | undefined {
  if (code === 0) {
    return failure
  }
  const inputClosedByExit = failure?.code === 'agent_input_closed'
  if (forMemory && inputClosedByExit) {
    return new NativeSessionError('agent_memory_exhausted')
  }
  if (!forMemory) {
    return failure ?? new NativeSessionError('agent_process_failed')
  }
  return failure
}

/**
 * A stdout chunk. A failed child is being stopped, and a drained memory exit has its result;
 * whatever either still prints is discarded. Otherwise it is reported before anything about it
 * changes, then `stdoutCounted` counts it.
 */
function received(state: ChildLifecycle, bytes: Buffer, now: number): ChildTransition {
  if (state.failure || drainOver(state, now)) {
    return { state, effects: [{ kind: 'recordDiscarded', bytes: bytes.length }] }
  }
  return {
    state,
    effects: [
      { kind: 'recordRead', bytes: bytes.length },
      { kind: 'followUp', event: { kind: 'stdoutCounted', bytes } },
    ],
  }
}

/**
 * A reported chunk is counted against the output limit and refused, or buffered and its lines
 * taken one at a time, each recorded and queued before the next is looked at. Its lines are taken
 * even if its report cancelled the turn: a read reports the failure first, whatever is queued.
 * `json` framing only buffers until the close.
 */
function counted(state: ChildLifecycle, bytes: Buffer): ChildTransition {
  const outputBytes = state.stream.outputBytes + bytes.length
  if (outputBytes > state.config.limits.outputBytes) {
    return {
      state: { ...state, stream: { ...state.stream, outputBytes } },
      effects: [
        { kind: 'recordRefused', bytes: bytes.length, reason: 'output limit' },
        refuse('agent_output_capacity', false),
      ],
    }
  }
  const buffer = Buffer.concat([state.stream.buffer, bytes])
  return {
    state: { ...state, stream: { ...state.stream, outputBytes, buffer } },
    effects: state.config.framing === 'lines' ? [{ kind: 'takeLine' }] : [],
  }
}

/** The follow-up that fails the turn once a refusal's report has run. */
function refuse(code: string, dropBuffer: boolean): ChildEffect {
  return { kind: 'followUp', event: { kind: 'reject', code, dropBuffer } }
}

/**
 * The next whole line of a chunk: recorded and queued, then the one after it is taken; or
 * reported as refused, with the rest still buffered, which then fails the turn. With no whole
 * line left, an unterminated rest over the frame limit is refused, and otherwise the reader is
 * woken.
 */
function lineTaken(state: ChildLifecycle, queuedBytes: number): ChildTransition {
  const { limits } = state.config
  const step = nextLine(state.stream.buffer, limits, queuedBytes)
  const next: ChildLifecycle = { ...state, stream: { ...state.stream, buffer: step.rest } }
  if (step.kind === 'line') {
    return {
      state: next,
      effects: [
        // Copies and counts only: the recorder walks nothing before the frame is queued.
        { kind: 'recordAccepted', line: step.line, frame: step.frame },
        { kind: 'enqueue', frame: step.frame, bytes: step.line.length },
        { kind: 'takeLine' },
      ],
    }
  }
  if (step.kind === 'refused') {
    return { state: next, effects: [step.report, refuse(step.code, true)] }
  }
  if (step.rest.length > limits.frameBytes) {
    return {
      state: next,
      effects: [
        { kind: 'recordRefused', bytes: step.rest.length, reason: 'frame limit' },
        refuse('agent_frame_capacity', true),
      ],
    }
  }
  return { state: next, effects: [{ kind: 'wake' }] }
}

/** A stderr chunk: counted to its limit, never kept, and discarded past the drain deadline. */
function receivedError(state: ChildLifecycle, chunk: Buffer, now: number): ChildTransition {
  if (drainOver(state, now)) {
    return { state, effects: [{ kind: 'recordStderr', chunk, accepted: false }] }
  }
  const errorBytes = state.stream.errorBytes + chunk.length
  const next: ChildLifecycle = { ...state, stream: { ...state.stream, errorBytes } }
  if (errorBytes > MAX_STDERR_BYTES) {
    return {
      state: next,
      effects: [
        { kind: 'recordStderr', chunk, accepted: false },
        refuse('agent_output_capacity', false),
      ],
    }
  }
  return {
    state: next,
    effects: [{ kind: 'recordStderr', chunk, accepted: !state.failure }],
  }
}

/** Whether a send may write: an earlier failure is reported as itself, not as a closed input. */
export function sendCheck(state: ChildLifecycle): NativeSessionError | undefined {
  if (state.failure) {
    return state.failure
  }
  const forMemory = state.process.kind === 'exited' && state.process.forMemory
  if (state.output.kind === 'closed' || forMemory || state.input.kind === 'refused') {
    return new NativeSessionError('agent_input_closed')
  }
  return undefined
}

export type ReadStep =
  | { kind: 'failure'; error: NativeSessionError }
  | { kind: 'frame' }
  | { kind: 'end' }
  | { kind: 'wait' }

/**
 * What a read does now: a failure first, then queued frames, then the memory exit once the output
 * has closed or the drain deadline has passed by the clock, then the end or a truncated frame.
 */
export function readStep(state: ChildLifecycle, queued: boolean, now: number): ReadStep {
  if (state.failure) {
    return { kind: 'failure', error: state.failure }
  }
  if (queued) {
    return { kind: 'frame' }
  }
  const outputClosed = state.output.kind === 'closed'
  const outputDrained = outputClosed || drainOver(state, now)
  const forMemory = state.process.kind === 'exited' && state.process.forMemory
  // Frames the CLI completed before the kernel killed it are read first.
  if (forMemory && outputDrained) {
    return { kind: 'failure', error: new NativeSessionError('agent_memory_exhausted') }
  }
  if (outputClosed) {
    if (state.stream.buffer.length) {
      return { kind: 'failure', error: new NativeSessionError('agent_truncated_frame') }
    }
    return { kind: 'end' }
  }
  return { kind: 'wait' }
}

/** What the next whole line of buffered stdout gives, with what is left after it. */
export type LineStep =
  | { kind: 'line'; line: Buffer; frame: unknown; rest: Buffer }
  | {
      kind: 'refused'
      code: 'agent_output_capacity' | 'agent_frame_capacity' | 'agent_protocol_invalid'
      report: Extract<ChildEffect, { kind: 'recordRefused' | 'recordInvalidLine' }>
      /** What is buffered after the line while it is reported; the report counts it as refused. */
      rest: Buffer
    }
  /** No whole line left; empty lines before the rest are dropped. */
  | { kind: 'none'; rest: Buffer }

/**
 * Takes the next whole line of `buffer`, skipping empty ones. Its checks run in order, so each
 * refusal keeps its code: the frame limit, UTF-8 decoding, the queue limit with the frames queued
 * now, then JSON parsing.
 */
export function nextLine(buffer: Buffer, limits: ChildLimits, queuedBytes: number): LineStep {
  let rest = buffer
  for (;;) {
    const newline = rest.indexOf(10)
    if (newline === -1) {
      return { kind: 'none', rest }
    }
    const line = rest.subarray(0, newline)
    rest = rest.subarray(newline + 1)
    if (line.length > limits.frameBytes) {
      return refusedLine('agent_frame_capacity', line, rest, 'frame limit')
    }
    if (!line.length) {
      continue
    }
    let text: string
    try {
      text = decodeUtf8(line)
    } catch {
      return invalidLine(rest, line.length)
    }
    if (queuedBytes + line.length > limits.queuedBytes) {
      return refusedLine('agent_output_capacity', line, rest, 'queue limit')
    }
    let frame: unknown
    try {
      frame = strictJson(text, limits.frameBytes)
    } catch {
      return invalidLine(rest, line.length)
    }
    return { kind: 'line', line, frame, rest }
  }
}

/** A refusal of a line over a limit: the refused bytes include the rest, which is then dropped. */
function refusedLine(
  code: 'agent_output_capacity' | 'agent_frame_capacity',
  line: Buffer,
  rest: Buffer,
  reason: StdoutRefusal,
): LineStep {
  return {
    kind: 'refused',
    code,
    report: { kind: 'recordRefused', bytes: line.length + 1 + rest.length, reason },
    rest,
  }
}

function invalidLine(rest: Buffer, bytes: number): LineStep {
  return {
    kind: 'refused',
    code: 'agent_protocol_invalid',
    report: { kind: 'recordInvalidLine', bytes, restBytes: rest.length },
    rest,
  }
}

function decodeUtf8(bytes: Buffer) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
