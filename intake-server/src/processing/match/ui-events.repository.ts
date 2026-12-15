import type { PoolClient } from 'pg'

/** Notified once by each committed transaction that appends events (migration 0076). */
export const UI_EVENT_CHANNEL = 'bench_ui_event'

/** Subscribes the session's connection to committed changes. */
export function listenForUiEvents(client: PoolClient) {
  return client.query(`LISTEN ${UI_EVENT_CHANNEL}`)
}
