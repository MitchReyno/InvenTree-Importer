import { readFileSync } from 'node:fs'

/** cgroup v2's events for the memory cgroup the current container runs in. */
export const CONTAINER_MEMORY_EVENTS = '/sys/fs/cgroup/memory.events'

/**
 * How many processes the kernel has killed in this container for running out of memory, or
 * undefined where there is no readable cgroup v2 count, such as on a host or a cgroup v1 VM.
 * Synchronous because it is read from a child's exit handler; the file is a few short lines.
 */
export function containerOomKills(path = CONTAINER_MEMORY_EVENTS): number | undefined {
  let events: string
  try {
    events = readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
  const count = /^oom_kill (\d+)$/m.exec(events)?.[1]
  return count === undefined ? undefined : Number(count)
}
