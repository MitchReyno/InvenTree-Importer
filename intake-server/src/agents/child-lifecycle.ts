import { strictJson } from '@invimport/contracts/json'
import { NativeSessionError } from './failure-model.ts'
import type { StdoutRefusal } from './raw-output.ts'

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
  /** A stdout chunk, with the bytes of the frames still queued for the reader. */
  | { kind: 'stdout'; bytes: Buffer; queuedBytes: number }
  | { kind: 'stderr'; chunk: Buffer }
  /** The input stream's `error` event: a write the CLI refused. */
  | { kind: 'inputError' }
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
  | { kind: 'recordInvalidLine'; bytes: number }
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
  | { kind: 'wake' }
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
      return fail(state, 'agent_input_closed')
    case 'abort':
      // `close` removes the abort listener: a cancellation after it changes nothing.
      if (state.output.kind === 'closed') {
        return { state, effects: [] }
      }
      return fail(state, 'agent_cancelled')
    case 'exit':
      return exited(state, event)
    case 'close':
      return closed(state, event.code)
    case 'stdout':
      return received(state, event, now)
    case 'stderr':
      return receivedError(state, event.chunk, now)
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
 * The first failure wins. Nothing more is read after one, so the queue and the partial line are
 * released, the group is stopped, and the escalation is armed once: it must not depend on the
 * caller leaving a backpressured input write.
 */
function fail(state: ChildLifecycle, code: string): ChildTransition {
  const effects: ChildEffect[] = []
  if (state.stream.buffer.length) {
    effects.push({ kind: 'recordPartialLine', bytes: state.stream.buffer.length })
  }
  effects.push({ kind: 'recordEndedEarly' })
  effects.push({ kind: 'discardQueued' })
  effects.push({ kind: 'terminateGroup' })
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
 * Every stream has closed. A `json` body is parsed now, an unterminated line is reported, and the
 * exit code decides the failure.
 */
function closed(state: ChildLifecycle, code: number | null): ChildTransition {
  const effects: ChildEffect[] = []
  const { framing, limits } = state.config
  let failure = state.failure
  let buffer = state.stream.buffer
  if (framing === 'json' && buffer.length && !failure) {
    try {
      const frame = strictJson(decodeUtf8(buffer), limits.frameBytes)
      effects.push({ kind: 'enqueue', frame, bytes: 0 })
      buffer = Buffer.alloc(0)
    } catch {
      failure = new NativeSessionError('agent_protocol_invalid')
    }
  }
  if (framing === 'lines' && buffer.length && !failure) {
    effects.push({ kind: 'recordUnterminated', bytes: buffer.length })
  }
  const forMemory = state.process.kind === 'exited' && state.process.forMemory
  effects.push({ kind: 'wake' })
  return {
    state: {
      ...state,
      output: { kind: 'closed', code },
      failure: exitFailure(failure, forMemory, code),
      stream: { ...state.stream, buffer },
    },
    effects,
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
 * whatever either still prints is discarded. Otherwise it is framed, and every accepted line is
 * recorded and queued before any refusal fails the turn.
 */
function received(
  state: ChildLifecycle,
  event: Extract<ChildEvent, { kind: 'stdout' }>,
  now: number,
): ChildTransition {
  const length = event.bytes.length
  if (state.failure || drainOver(state, now)) {
    return { state, effects: [{ kind: 'recordDiscarded', bytes: length }] }
  }
  const effects: ChildEffect[] = [{ kind: 'recordRead', bytes: length }]
  const framed = frameChunk(
    {
      framing: state.config.framing,
      limits: state.config.limits,
      buffer: state.stream.buffer,
      outputBytes: state.stream.outputBytes,
      queuedBytes: event.queuedBytes,
    },
    event.bytes,
  )
  for (const { line, frame } of framed.lines) {
    effects.push({ kind: 'recordAccepted', line, frame })
    effects.push({ kind: 'enqueue', frame, bytes: line.length })
  }
  let next: ChildLifecycle = {
    ...state,
    stream: { ...state.stream, buffer: framed.buffer, outputBytes: framed.outputBytes },
  }
  const refusal = framed.refusal
  if (refusal) {
    effects.push(refusal.report)
    const failed = fail(
      { ...next, stream: { ...next.stream, buffer: refusal.buffer } },
      refusal.code,
    )
    effects.push(...failed.effects)
    next = failed.state
    if (!refusal.atTail) {
      return { state: next, effects }
    }
  }
  if (state.config.framing === 'lines') {
    effects.push({ kind: 'wake' })
  }
  return { state: next, effects }
}

/** A stderr chunk: counted to its limit, never kept, and discarded past the drain deadline. */
function receivedError(state: ChildLifecycle, chunk: Buffer, now: number): ChildTransition {
  if (drainOver(state, now)) {
    return { state, effects: [{ kind: 'recordStderr', chunk, accepted: false }] }
  }
  const errorBytes = state.stream.errorBytes + chunk.length
  const counted: ChildLifecycle = { ...state, stream: { ...state.stream, errorBytes } }
  if (errorBytes > MAX_STDERR_BYTES) {
    const failed = fail(counted, 'agent_output_capacity')
    return {
      state: failed.state,
      effects: [{ kind: 'recordStderr', chunk, accepted: false }, ...failed.effects],
    }
  }
  return {
    state: counted,
    effects: [{ kind: 'recordStderr', chunk, accepted: !state.failure }],
  }
}

/** Whether a send may write: an earlier failure is reported as itself, not as a closed input. */
export function sendCheck(state: ChildLifecycle): NativeSessionError | undefined {
  if (state.failure) {
    return state.failure
  }
  const forMemory = state.process.kind === 'exited' && state.process.forMemory
  if (state.output.kind === 'closed' || forMemory) {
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

export interface FramingInput {
  framing: ChildFraming
  limits: ChildLimits
  /** The unterminated rest of the earlier chunks. */
  buffer: Buffer
  outputBytes: number
  /** Bytes of the frames already queued for the reader. */
  queuedBytes: number
}

export interface AcceptedLine {
  /** The line without its newline; may be a view of the chunk. */
  line: Buffer
  frame: unknown
}

export interface FrameRefusal {
  code: 'agent_output_capacity' | 'agent_frame_capacity' | 'agent_protocol_invalid'
  report: Extract<ChildEffect, { kind: 'recordRefused' | 'recordInvalidLine' }>
  /** What is still buffered when the turn fails, which the failure reports as a partial line. */
  buffer: Buffer
  /** Found in the rest after every whole line was taken; the reader is woken once more. */
  atTail: boolean
}

export interface FramedChunk {
  buffer: Buffer
  outputBytes: number
  lines: AcceptedLine[]
  refusal?: FrameRefusal
}

/**
 * Splits a stdout chunk into accepted lines and at most one refusal. The output limit is checked
 * before the chunk is buffered; then, for each whole line, the frame limit, UTF-8 decoding, the
 * queue limit and JSON parsing, in that order, so each refusal keeps its code. `json` framing only
 * buffers until the close.
 */
export function frameChunk(input: FramingInput, bytes: Buffer): FramedChunk {
  const { limits } = input
  const outputBytes = input.outputBytes + bytes.length
  if (outputBytes > limits.outputBytes) {
    return {
      buffer: input.buffer,
      outputBytes,
      lines: [],
      refusal: {
        code: 'agent_output_capacity',
        report: { kind: 'recordRefused', bytes: bytes.length, reason: 'output limit' },
        buffer: input.buffer,
        atTail: false,
      },
    }
  }
  let buffer = Buffer.concat([input.buffer, bytes])
  if (input.framing === 'json') {
    return { buffer, outputBytes, lines: [] }
  }
  const lines: AcceptedLine[] = []
  let queuedBytes = input.queuedBytes
  let newline: number
  while ((newline = buffer.indexOf(10)) !== -1) {
    const line = buffer.subarray(0, newline)
    buffer = buffer.subarray(newline + 1)
    if (line.length > limits.frameBytes) {
      const refused = line.length + 1 + buffer.length
      return refusedChunk(outputBytes, lines, 'agent_frame_capacity', refused, 'frame limit')
    }
    if (!line.length) {
      continue
    }
    let text: string
    try {
      text = decodeUtf8(line)
    } catch {
      return invalidLine(buffer, outputBytes, lines, line.length)
    }
    if (queuedBytes + line.length > limits.queuedBytes) {
      const refused = line.length + 1 + buffer.length
      return refusedChunk(outputBytes, lines, 'agent_output_capacity', refused, 'queue limit')
    }
    let frame: unknown
    try {
      frame = strictJson(text, limits.frameBytes)
    } catch {
      return invalidLine(buffer, outputBytes, lines, line.length)
    }
    lines.push({ line, frame })
    queuedBytes += line.length
  }
  if (buffer.length > limits.frameBytes) {
    const tail = refusedChunk(
      outputBytes,
      lines,
      'agent_frame_capacity',
      buffer.length,
      'frame limit',
    )
    return { ...tail, refusal: tail.refusal && { ...tail.refusal, atTail: true } }
  }
  return { buffer, outputBytes, lines }
}

/** A refusal of bytes over a limit: the refused bytes include the rest, so nothing is left. */
function refusedChunk(
  outputBytes: number,
  lines: AcceptedLine[],
  code: FrameRefusal['code'],
  refused: number,
  reason: StdoutRefusal,
): FramedChunk {
  const empty = Buffer.alloc(0)
  return {
    buffer: empty,
    outputBytes,
    lines,
    refusal: {
      code,
      report: { kind: 'recordRefused', bytes: refused, reason },
      buffer: empty,
      atTail: false,
    },
  }
}

// TODO(KI-042): the newline and the rest of the chunk are reported as a partial line.
function invalidLine(
  rest: Buffer,
  outputBytes: number,
  lines: AcceptedLine[],
  bytes: number,
): FramedChunk {
  return {
    buffer: rest,
    outputBytes,
    lines,
    refusal: {
      code: 'agent_protocol_invalid',
      report: { kind: 'recordInvalidLine', bytes },
      buffer: rest,
      atTail: false,
    },
  }
}

function decodeUtf8(bytes: Buffer) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
