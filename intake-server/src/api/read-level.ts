import type { IncomingHttpHeaders } from 'node:http'
import { READ_LEVEL_HEADER } from '@invimport/contracts'

/** The read level that added session continuations to the session and Processing reads. */
const CONTINUATIONS = 1
/** The read level that added `crashed` as what stopped a session. */
const CRASHED_STOP = 2

/** The read level a request declares; 0 for a build from before read levels. */
function readLevel(headers: IncomingHttpHeaders) {
  const named = headers[READ_LEVEL_HEADER]
  const level = typeof named === 'string' && /^\d{1,4}$/.test(named) ? Number(named) : 0
  return level
}

/**
 * A session or Processing read in the shape the requesting build reads: a build from before
 * continuations validates against schemas without the field and refuses a response with it, so
 * it gets every `continuation` taken out; a level-1 build doesn't list `crashed`, so it gets
 * `failed`, which advises the same Start fresh.
 */
export function forReadLevel<T>(headers: IncomingHttpHeaders, value: T): T {
  const level = readLevel(headers)
  if (level < CONTINUATIONS) {
    return withoutContinuations(value)
  }
  return level < CRASHED_STOP ? withCrashedAsFailed(value) : value
}

function withCrashedAsFailed<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => withCrashedAsFailed(item)) as T
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key === 'continuation' && (item as { stopped?: string } | null)?.stopped === 'crashed') {
        // `lot_group` came with `crashed`, so a level-1 client knows neither.
        const { lot_group: _group, ...older } = item as { lot_group?: true }
        return [key, { ...older, stopped: 'failed' }]
      }
      return [key, withCrashedAsFailed(item)]
    }),
  ) as T
}

function withoutContinuations<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => withoutContinuations(item)) as T
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'continuation')
      .map(([key, item]) => [key, withoutContinuations(item)]),
  ) as T
}
