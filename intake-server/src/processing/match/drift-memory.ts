import type { Clock } from '#/time/clock.ts'

/**
 * How long the drift scan leaves out a lot it looked at while its batch's stream stays put. A
 * backstop for a write that changes what the decision read without appending an event.
 */
export const DRIFT_SKIP_MS = 60_000

/** One drifted lot the drift scan locked and decided, searched or not. */
export type DriftLook = {
  lotId: string
  /** The batch stream's head, read as the transaction's first statement. */
  head: string
  /** The database's transaction time, as text so its microseconds survive the round trip. */
  lookedAt: string
}

/**
 * What one sweep's drift scans remember of the lots they looked at. The drift query leaves a lot
 * out while its look is unexpired and its batch's stream head is unchanged, and orders the page by
 * when each lot was last looked at, so lots that have waited longer come first.
 */
export function driftMemory(clock: Pick<Clock, 'now'>) {
  const looks = new Map<string, DriftLook & { until: number }>()

  return {
    /** The unexpired looks as the drift query's jsonb array, dropping the expired ones. */
    current() {
      const at = clock.now()
      const rows: Array<{ lot_id: string; head: string; looked_at: string }> = []
      for (const [lotId, look] of looks) {
        if (look.until <= at) {
          looks.delete(lotId)
          continue
        }
        rows.push({ lot_id: lotId, head: look.head, looked_at: look.lookedAt })
      }
      return JSON.stringify(rows)
    },

    /** Records the looks a committed drift transaction took. */
    record(taken: readonly DriftLook[]) {
      const until = clock.now() + DRIFT_SKIP_MS
      for (const look of taken) {
        looks.set(look.lotId, { ...look, until })
      }
    },
  }
}

export type DriftMemory = ReturnType<typeof driftMemory>
