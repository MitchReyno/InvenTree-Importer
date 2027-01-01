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
  /** The lot's batch stream. */
  streamId: string
  /** The batch stream's head, read as the transaction's first statement. */
  head: string
  /** The database's transaction time, as text so its microseconds survive the round trip. */
  lookedAt: string
}

/** A remembered look as the drift scan reads it: no head once its skip has expired. */
export type RememberedLook = {
  lot_id: string
  stream_id: string
  head: string | null
  looked_at: string
}

/**
 * The drift query's jsonb looks, given each stream's head now: a look skips its lot while that
 * head is still the one it was taken under.
 */
export function driftQueryLooks(
  looks: readonly RememberedLook[],
  heads: ReadonlyMap<string, string>,
) {
  return JSON.stringify(
    looks.map((look) => ({
      lot_id: look.lot_id,
      skip: look.head !== null && heads.get(look.stream_id) === look.head,
      looked_at: look.looked_at,
    })),
  )
}

/**
 * What one sweep's drift scans remember of the lots they looked at. The drift scan leaves a lot
 * out while its look is under `DRIFT_SKIP_MS` old and its batch's stream head is unchanged, and
 * orders the page by when each lot was last looked at, for `DRIFT_ORDER_MS`, so lots that have
 * waited longer come first.
 */
export function driftMemory(clock: Pick<Clock, 'now'>) {
  const looks = new Map<string, DriftLook & { at: number }>()

  return {
    /** The looks still ordering the page: no head once a skip expires, none past ordering. */
    current() {
      const now = clock.now()
      const rows: RememberedLook[] = []
      for (const [lotId, look] of looks) {
        const age = now - look.at
        if (age >= DRIFT_ORDER_MS) {
          looks.delete(lotId)
          continue
        }
        const head = age < DRIFT_SKIP_MS ? look.head : null
        rows.push({ lot_id: lotId, stream_id: look.streamId, head, looked_at: look.lookedAt })
      }
      return rows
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
