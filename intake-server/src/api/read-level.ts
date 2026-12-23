import type { IncomingHttpHeaders } from 'node:http'
import { READ_LEVEL_HEADER } from '@invimport/contracts'

/**
 * The read level that added each field. Level 1 added session continuations to the session and
 * Processing reads; level 2 added Match work and parked jobs to the header, attention, Processing
 * and activity reads; level 3 added whether a model list is being read to the catalogue read;
 * level 4 added who made a revision or a reading, and a proposal's observations, to the session
 * history and batch activity reads; level 5 added what a turn was refused for to the failure
 * details read; level 6 added what became of a message sent to one session, and each lot's brief in
 * a group's, to the session history read.
 * Each name is unique to its field across those reads.
 */
const FIELD_LEVEL: Readonly<Record<string, number>> = {
  continuation: 1,
  match_work: 2,
  match_batches: 2,
  parked: 2,
  resume_unavailable: 2,
  archived_batch: 2,
  read_underway: 3,
  authorship: 4,
  cited_observations: 4,
  revision_source: 4,
  change_kinds: 4,
  refused_tool: 5,
  undelivered: 6,
  moved_from: 6,
  moved_to: 6,
  lot_briefs: 6,
}

/** The read level a request declares; 0 for a build from before read levels. */
function readLevel(headers: IncomingHttpHeaders) {
  const named = headers[READ_LEVEL_HEADER]
  const level = typeof named === 'string' && /^\d{1,4}$/.test(named) ? Number(named) : 0
  return level
}

/**
 * A read in the shape the requesting build reads: an older build validates against schemas
 * without a later level's fields and refuses a response with them, so it gets each taken out.
 */
export function forReadLevel<T>(headers: IncomingHttpHeaders, value: T): T {
  const level = readLevel(headers)
  return Object.values(FIELD_LEVEL).some((added) => added > level) ? within(value, level) : value
}

function within<T>(value: T, level: number): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => within(item, level)) as T
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => (FIELD_LEVEL[key] ?? 0) <= level)
      .map(([key, item]) => [key, within(item, level)]),
  ) as T
}
