/** One guest launch from the relay's `guest_launch` line: its run ID and the lane it serves. */
export interface Launch {
  runId: string
  lanePort?: number
}

/**
 * The relay's own launches in a relay log. The relay also forwards `tool-turn.sh`'s per-container
 * records, under the same run ID, and the log may end in a record still being written; only
 * complete lines count, and only records the relay wrote: an older relay's, with no role, a tool
 * route's `dispatch`, or the plain route's `supervisor` container, named `bench-turn-<run>`.
 */
export function relayLaunches(log: string): Launch[] {
  const lines = log.split('\n')
  lines.pop()
  const launches: Launch[] = []
  for (const line of lines) {
    if (!line.startsWith('{"event":"guest_launch"')) {
      continue
    }
    const entry = JSON.parse(line) as {
      run_id: string
      lane_port?: number
      role?: string
      name?: string
    }
    const relays =
      entry.role === undefined ||
      entry.role === 'dispatch' ||
      (entry.role === 'supervisor' && entry.name === `bench-turn-${entry.run_id}`)
    if (!relays) {
      continue
    }
    launches.push({ runId: entry.run_id, lanePort: entry.lane_port })
  }
  return launches
}
