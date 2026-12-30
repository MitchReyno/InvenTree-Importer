import type { Clock } from '#/time/clock.ts'

/** How long the claim pass leaves a finished lot it couldn't seal before it looks at it again. */
export const RESTART_LOOK_MS = 20_000

/**
 * When it looks again though nothing it knows of changed. A backstop for a write that changes what
 * the look read without appending an event.
 */
export const RESTART_RECHECK_MS = 10 * 60_000

/** What a look at a lot rested on, read before it: a change to either is worth another look. */
export interface RestartBasis {
  /** The head of the lot's batch stream, which moves with every change to the batch. */
  head: string | undefined
  /** The revision of the agent settings. */
  settings: string
}

/**
 * The finished lots with a notice that the claim pass looked at and couldn't seal yet. Each is left
 * out, with no lock taken and nothing sealed, for `RESTART_LOOK_MS` and then until its batch or the
 * agent settings change.
 */
export function restartLooks(clock: Pick<Clock, 'now'>) {
  const looks = new Map<string, RestartBasis & { at: number }>()
  return {
    /** Forgets every lot but these, the ones still waiting. */
    keep(jobIds: readonly string[]) {
      const waiting = new Set(jobIds)
      for (const jobId of looks.keys()) {
        if (!waiting.has(jobId)) {
          looks.delete(jobId)
        }
      }
    },
    due(jobId: string, now: RestartBasis) {
      const look = looks.get(jobId)
      if (!look) {
        return true
      }
      const age = clock.now() - look.at
      const changed = look.head !== now.head || look.settings !== now.settings
      return age >= (changed ? RESTART_LOOK_MS : RESTART_RECHECK_MS)
    },
    /** A committed look that left the lot as it was. */
    record(jobId: string, basis: RestartBasis) {
      looks.set(jobId, { ...basis, at: clock.now() })
    },
  }
}

export type RestartLooks = ReturnType<typeof restartLooks>
