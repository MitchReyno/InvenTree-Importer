// A VM turn's raw output record crosses each hop as a trailing `{ raw_output }` frame, sent after
// the unchanged terminal frame. The outcome never waits on it: each receiver latches the terminal
// result first, then reads the trailer within a bound and checks it, or goes on without one.
import type { Duplex } from 'node:stream'
import { assertRawOutputCapture, type RawOutputCaptureDto } from '@invimport/contracts'
import type { RawOutputSource } from '#/agents/raw-output.ts'
import type { RawOutputProvider } from '#/agents/raw-output.ts'
import { Frames, frameLimit } from './frames.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { nextCaptureUnit } from '#/agents/raw-output.ts'

/** How long a receiver waits for the trailer after the terminal frame. */
export const RAW_OUTPUT_TRAILER_WAIT_MS = 500

/** The greeting and command field that negotiates the trailer on a hop. */
export const RAW_OUTPUT_FIELD = 'raw_output'

export type TrailerHop = 'worker' | 'final'

/**
 * `invalid`: not a capture; `oversized`: its frame would pass the frame limit; `withheld_route`:
 * text on a route that keeps none; `unreadable`: the trailer's frame failed to read; `late`: it
 * came after the wait, the cutoff or an abort; `cutoff`: no time was left to send it.
 */
export type TrailerDrop =
  'invalid' | 'oversized' | 'withheld_route' | 'unreadable' | 'late' | 'cutoff'

/** Logs a dropped record as a fixed event; nothing of the record is logged. */
export function reportTrailerDrop(hop: TrailerHop, reason: TrailerDrop) {
  rawOutputEvents.emit({ event: 'raw_output_dropped', hop, reason })
}

/** A turn's selection, as far as the route check needs it. */
export interface TrailerRoute {
  provider: RawOutputProvider
  authentication: 'subscription' | 'api_key'
}

/**
 * Whether the route may keep text: an API key, or a Claude subscription, whose token the guest
 * reads again at the end. Every other route keeps totals only.
 */
function keepsText(route: TrailerRoute) {
  return route.authentication === 'api_key' || route.provider === 'claude'
}

/**
 * The trailer's bytes, checked and serialized once, or undefined when the record fails its
 * check or its frame would pass the limit; then no trailer is sent.
 */
export function trailerBytes(
  capture: RawOutputCaptureDto,
  hop: TrailerHop,
  maxBytes: number = frameLimit,
) {
  try {
    assertRawOutputCapture(capture)
  } catch {
    reportTrailerDrop(hop, 'invalid')
    return undefined
  }
  const data = Buffer.from(JSON.stringify({ [RAW_OUTPUT_FIELD]: capture }))
  if (data.length > maxBytes) {
    reportTrailerDrop(hop, 'oversized')
    return undefined
  }
  return data
}

/** The record a trailer frame carries, checked against the turn's route, or undefined. */
export function readTrailer(
  frame: Record<string, unknown>,
  route: TrailerRoute,
  hop: TrailerHop,
): RawOutputCaptureDto | undefined {
  const keys = Object.keys(frame)
  const capture = frame[RAW_OUTPUT_FIELD]
  try {
    if (keys.length !== 1 || keys[0] !== RAW_OUTPUT_FIELD) {
      throw new Error('invalid_raw_output')
    }
    assertRawOutputCapture(capture)
  } catch {
    reportTrailerDrop(hop, 'invalid')
    return undefined
  }
  if (!keepsText(route) && (capture.stdout.text !== '' || capture.stderr.text !== '')) {
    reportTrailerDrop(hop, 'withheld_route')
    return undefined
  }
  return capture
}

export interface TrailerWait {
  frames: Frames
  /** The connection the reader now owns: it ends it however the wait ends. */
  socket: Duplex
  route: TrailerRoute
  hop: TrailerHop
  /** The capture cutoff, on the `performance.now()` clock. */
  cutoff: number
  /** Worker shutdown; drops the record alone. */
  signal?: AbortSignal
  waitMs?: number
  now?: () => number
}

/**
 * Reads the trailer after a latched terminal frame, for at most the wait and never past the
 * cutoff. Never rejects: a late, partial, malformed or oversized trailer, a closed stream or an
 * abort loses the record and nothing else, and the socket is destroyed either way.
 */
export async function awaitTrailer(wait: TrailerWait): Promise<RawOutputCaptureDto | undefined> {
  const now = wait.now ?? (() => performance.now())
  const started = now()
  const limit = Math.min(wait.waitMs ?? RAW_OUTPUT_TRAILER_WAIT_MS, wait.cutoff - started)
  // A frame read after this, though it beat an overdue timer, is late.
  const deadline = started + limit
  if (limit <= 0 || wait.signal?.aborted) {
    wait.socket.destroy()
    reportTrailerDrop(wait.hop, 'late')
    return undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const given = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), limit)
    onAbort = () => resolve('late')
    wait.signal?.addEventListener('abort', onAbort, { once: true })
  })
  // The frame's parse, and its check below, each run as a capture unit of their own.
  await nextCaptureUnit()
  const read = wait.frames.read().then(
    (frame) => frame,
    () => 'unreadable' as const,
  )
  try {
    const result = await Promise.race([read, given])
    if (result === 'late' || result === 'unreadable') {
      reportTrailerDrop(wait.hop, result)
      return undefined
    }
    if (now() >= deadline || wait.signal?.aborted) {
      reportTrailerDrop(wait.hop, 'late')
      return undefined
    }
    await nextCaptureUnit()
    return readTrailer(result, wait.route, wait.hop)
  } finally {
    clearTimeout(timer)
    if (onAbort) {
      wait.signal?.removeEventListener('abort', onAbort)
    }
    wait.socket.destroy()
  }
}

/**
 * A sink's source for a record another process captured and this hop reads. Nothing is read or
 * parsed until the sink is taken, which happens only after this hop has settled or sent its own
 * terminal frame. A sink discarded first closes the socket without reading it.
 */
export function trailerSource(
  provider: RawOutputProvider,
  read: () => Promise<RawOutputCaptureDto | undefined>,
  socket: { destroy(): void },
  discarded: AbortSignal,
  /** The capture cutoff on the `performance.now()` clock; a socket still unread then is closed. */
  cutoff: number,
): RawOutputSource {
  let started = false
  let expiry: ReturnType<typeof setTimeout> | undefined

  const close = () => {
    clearTimeout(expiry)
    discarded.removeEventListener('abort', close)
    if (!started) {
      started = true
      socket.destroy()
    }
  }

  if (discarded.aborted) {
    close()
  } else {
    discarded.addEventListener('abort', close, { once: true })
    // A settlement that runs past the cutoff can no longer use the record: nothing waits for it.
    expiry = setTimeout(close, Math.max(0, cutoff - performance.now()))
    expiry.unref()
  }
  return {
    provider,
    finalize: () => {
      if (started) {
        return Promise.resolve(undefined)
      }
      started = true
      clearTimeout(expiry)
      discarded.removeEventListener('abort', close)
      return read()
    },
  }
}

/** The milliseconds left before `cutoff`, as sent to the next hop. */
export function remainingMs(cutoff: number, now: () => number = () => performance.now()) {
  return Math.max(0, Math.floor(cutoff - now()))
}

/**
 * The local cutoff from a hop's `raw_output` field, which carries the milliseconds left when it
 * was sent, or undefined when the field is absent or malformed.
 */
export function receivedCutoff(
  field: unknown,
  now: () => number = () => performance.now(),
): number | undefined {
  if (!field || typeof field !== 'object' || Array.isArray(field)) {
    return undefined
  }
  const left = (field as Record<string, unknown>).cutoff_ms
  if (typeof left !== 'number' || !Number.isSafeInteger(left) || left < 0) {
    return undefined
  }
  return now() + left
}
