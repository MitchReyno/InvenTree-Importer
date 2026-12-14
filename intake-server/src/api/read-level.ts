import type { IncomingHttpHeaders } from 'node:http'
import { READ_LEVEL_HEADER } from '@invimport/contracts'

/**
 * The read level that added each field. Level 1 added session continuations to the session and
 * Processing reads; level 2 added Match work and parked jobs to the header, attention, Processing
 * and activity reads; level 3 added a continuation's `lot_group` and its lot's `departure`. Each
 * name is unique to its field across those reads.
 */
const FIELD_LEVEL: Readonly<Record<string, number>> = {
  continuation: 1,
  match_work: 2,
  match_batches: 2,
  parked: 2,
  resume_unavailable: 2,
  archived_batch: 2,
  lot_group: 3,
  departure: 3,
}

/** The read level that added `crashed` as what stopped a session, with its `lot_group`. */
const CRASHED_STOP = 3

/** The read level a request declares; 0 for a build from before read levels. */
function readLevel(headers: IncomingHttpHeaders) {
  const named = headers[READ_LEVEL_HEADER]
  const level = typeof named === 'string' && /^\d{1,4}$/.test(named) ? Number(named) : 0
  return level
}

/**
 * A read in the shape the requesting build reads: an older build validates against schemas
 * without a later level's fields and refuses a response with them, so it gets each taken out. A
 * build below level 3 doesn't list `crashed` either, so a continuation stopped `crashed` reads
 * `failed`, which advises the same Start fresh; the interrupted session it belongs to reads
 * `resume_unavailable`, and its interrupted attempt or job `failed`, the states that build already
 * counts as failed. Only the response changes; the retained state doesn't.
 */
export function forReadLevel<T>(headers: IncomingHttpHeaders, value: T): T {
  const level = readLevel(headers)
  return Object.values(FIELD_LEVEL).some((added) => added > level) || level < CRASHED_STOP
    ? within(value, level)
    : value
}

function within<T>(value: T, level: number): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => within(item, level)) as T
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  // An older build counts an interrupted session as failed only when its session state is
  // `resume_unavailable`, so a crash-limited one it can't read as `crashed` is sent that state.
  const crashed =
    level < CRASHED_STOP &&
    (value as { continuation?: { stopped?: string } | null }).continuation?.stopped === 'crashed'
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => (FIELD_LEVEL[key] ?? 0) <= level)
      .map(([key, item]) => {
        if (crashed && key === 'session_state' && item === 'interrupted') {
          return [key, 'resume_unavailable']
        }
        // Its Agents row reads an ended attempt by the attempt's own state, so that reads failed.
        if (crashed && key === 'state' && item === 'interrupted') {
          return [key, 'failed']
        }
        if (
          key === 'continuation' &&
          level < CRASHED_STOP &&
          (item as { stopped?: string } | null)?.stopped === 'crashed'
        ) {
          return [key, within({ ...(item as object), stopped: 'failed' }, level)]
        }
        return [key, within(item, level)]
      }),
  ) as T
}

/**
 * Marks a header work item whose session is crash-limited (`crashedStop`). A header item carries
 * no continuation, only the `resume_unavailable` flag level 2 added, so this marker, which no
 * response serializes, tells `forHeaderReadLevel` which items to project for an older build.
 */
export const CRASH_LIMITED: unique symbol = Symbol('crash_limited')

/** The read level that added the header's `resume_unavailable` flag. */
const RESUME_FLAG = 2

/**
 * The header read in the shape the requesting build reads (`forReadLevel`). A build below level 2
 * has no `resume_unavailable` flag and classifies a work item by its own state, so a crash-limited
 * item, and its interrupted steps, read `failed` there, as Processing shows them. Only the response
 * changes.
 */
export function forHeaderReadLevel<T extends { work: readonly object[] }>(
  headers: IncomingHttpHeaders,
  value: T,
): T {
  if (readLevel(headers) >= RESUME_FLAG) {
    return forReadLevel(headers, value)
  }
  const work = value.work.map((item) => {
    const marked = item as {
      [CRASH_LIMITED]?: true
      state?: string
      steps?: { state: string }[]
    }
    if (!marked[CRASH_LIMITED]) {
      return item
    }
    return {
      ...item,
      ...(marked.state === 'interrupted' ? { state: 'failed' } : {}),
      ...(marked.steps
        ? {
            steps: marked.steps.map((step) =>
              step.state === 'interrupted' ? { ...step, state: 'failed' } : step,
            ),
          }
        : {}),
    }
  })
  return forReadLevel(headers, { ...value, work })
}
