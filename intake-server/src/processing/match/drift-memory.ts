import type { Clock } from '#/time/clock.ts'

/**
 * How long the drift scan leaves out a lot it looked at while its batch's stream stays put. A
 * backstop for a write that changes what the decision read without appending an event.
 */
export const DRIFT_SKIP_MS = 60_000

/**
 * How long a look still orders the page after its skip expires, so lots looked at again go back
 * behind the lots that have waited longer rather than ahead on their old writes.
 */
export const DRIFT_ORDER_MS = 10 * 60_000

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
 * out while its look is under `DRIFT_SKIP_MS` old and its batch's stream head is unchanged, and
 * orders the page by when each lot was last looked at, for `DRIFT_ORDER_MS`, so lots that have
 * waited longer come first.
 */
export function driftMemory(clock: Pick<Clock, 'now'>) {
  const looks = new Map<string, DriftLook & { at: number }>()

  return {
    /** The looks as the drift query's jsonb array: no head once a skip expires, none past ordering. */
    current() {
      const now = clock.now()
      const rows: Array<{ lot_id: string; head: string | null; looked_at: string }> = []
      for (const [lotId, look] of looks) {
        const age = now - look.at
        if (age >= DRIFT_ORDER_MS) {
          looks.delete(lotId)
          continue
        }
        const head = age < DRIFT_SKIP_MS ? look.head : null
        rows.push({ lot_id: lotId, head, looked_at: look.lookedAt })
      }
      return JSON.stringify(rows)
    },

    /** Records the looks a committed drift transaction took. */
    record(taken: readonly DriftLook[]) {
      const at = clock.now()
      for (const look of taken) {
        looks.set(look.lotId, { ...look, at })
      }
    },
  }
}

export type DriftMemory = ReturnType<typeof driftMemory>
