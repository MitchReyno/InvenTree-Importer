import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  LIVE_MAX_PROGRESS_FRAMES,
  type LiveFrameDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { ENDED_SESSIONS } from './source'

export type ProgressFrame = Extract<LiveFrameDto, { type: 'progress' }>
type ChangedFrame = Extract<LiveFrameDto, { type: 'changed' }>
type PushedLine = NonNullable<ProgressFrame['status']>

/** Each attempt's newest pushed status line. */
export type PushedLines = ReadonlyMap<string, PushedLine>

const NO_LINES: PushedLines = new Map()

/**
 * Status lines the live channel pushed, kept apart from every retained read: they are shown in
 * place of a read's older line and never verify, enable or disable a command.
 */
class LiveProgress {
  #lines = NO_LINES
  readonly #listeners = new Set<() => void>()

  lines() {
    return this.#lines
  }

  subscribe(listener: () => void) {
    this.#listeners.add(listener)

    return () => {
      this.#listeners.delete(listener)
    }
  }

  publish(frames: readonly ProgressFrame[]) {
    const lines = new Map(this.#lines)
    for (const { session_id, status } of frames) {
      const held = lines.get(session_id)
      if (status && (!held || BigInt(status.seq) > BigInt(held.seq))) {
        lines.set(session_id, status)
      }
    }
    this.#replace(lines)
  }

  /** Coverage was lost or replaced, so nothing says the held lines are still the newest. */
  clear() {
    if (this.#lines.size > 0) {
      this.#replace(NO_LINES)
    }
  }

  #replace(lines: PushedLines) {
    this.#lines = lines
    for (const listener of this.#listeners) {
      listener()
    }
  }
}

const stores = new WeakMap<QueryClient, LiveProgress>()

/** The pushed lines of a query client, created on first use. */
export function liveProgress(client: QueryClient) {
  let store = stores.get(client)
  if (!store) {
    store = new LiveProgress()
    stores.set(client, store)
  }

  return store
}

export function usePushedLines() {
  const store = liveProgress(useQueryClient())
  const subscribe = useCallback((notify: () => void) => store.subscribe(notify), [store])

  return useSyncExternalStore(subscribe, () => store.lines())
}

/**
 * One socket's `progress` frames waiting for the `changed` frame that covers them. They are
 * handed over only to that frame, and whether they are all of its window decides if its status
 * lines need a read.
 */
export class ProgressBuffer {
  #frames: ProgressFrame[] = []
  readonly #discarded = new Set<string>()

  hold(frame: ProgressFrame) {
    if (this.#frames.length < LIVE_MAX_PROGRESS_FRAMES) {
      this.#frames.push(frame)
    } else {
      this.#discarded.add(frame.stream_id)
    }
  }

  /** The window's frames, and whether they say everything its status lines do. */
  take(window: ChangedFrame): { frames: ProgressFrame[]; complete: boolean } {
    const held = this.#frames.filter((frame) => frame.stream_id === window.stream_id)
    this.#frames = this.#frames.filter((frame) => frame.stream_id !== window.stream_id)
    const frames = window.reset ? [] : held.filter((frame) => frame.sequence === window.sequence)
    const discarded = this.#discarded.delete(window.stream_id) || frames.length < held.length

    return {
      frames,
      complete:
        window.status_covered &&
        !discarded &&
        frames.length > 0 &&
        frames.length === window.progress_count,
    }
  }

  clear() {
    this.#frames = []
    this.#discarded.clear()
  }
}

/** What a row of a session read says about its attempt and its newest line. */
interface StatusRow {
  attempt_id?: string
  state: string
  session_state?: string | null
  latest_status?: { text: string; at: string; seq?: string } | null
}

const ENDED_ATTEMPTS: ReadonlySet<string> = new Set(['cancelled', 'superseded'])

/** The line to show in place of the row's own, if one was pushed after it. */
function newerLine(row: StatusRow, lines: PushedLines) {
  const pushed = row.attempt_id === undefined ? undefined : lines.get(row.attempt_id)
  const live =
    row.session_state &&
    row.session_state !== 'finished' &&
    !ENDED_SESSIONS.has(row.session_state) &&
    !ENDED_ATTEMPTS.has(row.state)
  if (!pushed || !live) {
    return undefined
  }
  const own = row.latest_status
  // A line with no sequence comes from an earlier server and can't be compared.
  if (own && (own.seq === undefined || BigInt(own.seq) >= BigInt(pushed.seq))) {
    return undefined
  }

  return pushed
}

/**
 * A session read's row with its attempt's newest pushed line, if that is newer than the row's own.
 * A read that failed or paused shows its own lines only, so callers leave its rows alone. One that
 * is reading again keeps the pushed line, and its own standing says it is updating.
 */
export function withPushedLine<Row extends StatusRow>(row: Row, lines: PushedLines): Row {
  const pushed = newerLine(row, lines)

  return pushed ? { ...row, latest_status: pushed } : row
}

/** A Processing snapshot with its jobs' newest pushed lines, unless its read failed or paused. */
export function usePushedSnapshot(snapshot: ProcessingSnapshotDto | undefined, usable: boolean) {
  const lines = usePushedLines()

  return useMemo(
    () =>
      snapshot && usable
        ? { ...snapshot, jobs: snapshot.jobs.map((job) => withPushedLine(job, lines)) }
        : snapshot,
    [snapshot, usable, lines],
  )
}
