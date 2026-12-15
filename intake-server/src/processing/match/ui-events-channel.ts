import type { Pool } from 'pg'

import { discardClient } from '#/db/database.ts'
import type { Clock } from '#/time/clock.ts'

import type { SubscribeToCommits } from './sweep-schedule.ts'

/** Notified once by each committed transaction that appends events (migration 0076). */
export const UI_EVENT_CHANNEL = 'bench_ui_event'

/** How long LISTEN may take before the attempt is refused and its connection discarded. */
export const MATCH_LISTEN_TIMEOUT_MS = 5000

/**
 * Listens for commit notifications on a client of its own. A failed connection is released as
 * broken and reported once through `lost`; closing discards the connection rather than returning
 * a listening session to the pool. A LISTEN that has not answered by its deadline, or when `signal`
 * aborts, is refused and its connection discarded: a stalled socket gives no error of its own.
 */
export function subscribeToCommits(pool: Pool, clock: Clock): SubscribeToCommits {
  return async ({ notified, lost, signal }) => {
    const client = await pool.connect()
    if (signal.aborted) {
      // Stopped during checkout: the client never listened, and the sweep is closing.
      discardClient(client)
      throw signal.reason
    }
    let listening = false
    let released = false
    let failure: unknown

    const release = () => {
      if (!released) {
        released = true
        discardClient(client)
      }
    }

    // TODO(#849): a listener whose peer goes silent without failing is never detected.
    client.on('notification', (message) => {
      if (listening && message.channel === UI_EVENT_CHANNEL) {
        notified()
      }
    })
    // pg-pool drops its idle error handler on checkout, so the client needs its own. Attached
    // before LISTEN, and kept after release so a late error is never unhandled.
    client.on('error', (error) => {
      if (released) {
        return
      }
      if (!listening) {
        failure ??= error
        return
      }
      listening = false
      release()
      lost(error)
    })
    try {
      await answeredWithin(client.query(`LISTEN ${UI_EVENT_CHANNEL}`), clock, signal)
    } catch (error) {
      release()
      throw failure ?? error
    }
    if (failure !== undefined) {
      release()
      throw failure
    }
    listening = true
    return {
      async close() {
        listening = false
        release()
      },
    }
  }
}

/** `query`'s answer, or a refusal at `MATCH_LISTEN_TIMEOUT_MS` or when `signal` aborts. */
function answeredWithin(query: Promise<unknown>, clock: Clock, signal: AbortSignal) {
  let cancel = () => {}

  let refuse = () => {}

  return new Promise<void>((resolve, reject) => {
    // Handled first: a refused query still rejects once its connection is discarded.
    void query.then(() => resolve(), reject)
    refuse = () => reject(signal.reason)
    if (signal.aborted) {
      refuse()
      return
    }
    cancel = clock.after(MATCH_LISTEN_TIMEOUT_MS, () => reject(new Error('match_listen_timeout')))
    signal.addEventListener('abort', refuse, { once: true })
  }).finally(() => {
    cancel()
    signal.removeEventListener('abort', refuse)
  })
}
