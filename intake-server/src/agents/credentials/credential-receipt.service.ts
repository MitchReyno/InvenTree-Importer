import type { Pool, PoolClient } from 'pg'
import { isStoredDataFault, StoredDataRefusal } from '#/errors/stored-data-fault.ts'
import { discardClient } from '#/db/database.ts'
import { CommandPayloadConflict } from '#/db/authority.ts'
import { ProcessingError } from '#/processing/model.ts'
import { clock } from '#/time/clock.ts'

/** The owner must discard any connection still doing work when the race expires. */
export async function beforeCredentialDeadline<T>(deadline: number, start: () => Promise<T>) {
  const remaining = deadline - clock.now()
  if (remaining <= 0) {
    throw new ProcessingError('credential_unavailable', 503)
  }
  let cancelTimer: (() => void) | undefined
  const expiry = new Promise<never>((_, reject) => {
    cancelTimer = clock.after(remaining, () =>
      reject(new ProcessingError('credential_unavailable', 503)),
    )
  })
  try {
    const value = await Promise.race([start(), expiry])
    if (clock.now() >= deadline) {
      throw new ProcessingError('credential_unavailable', 503)
    }
    return value
  } finally {
    cancelTimer?.()
  }
}

/** A late checkout never starts work. A lost COMMIT reply requires replay by the same key. */
export async function credentialReceipt<T>(
  pool: Pool,
  deadline: number,
  phase: 'lookup' | 'acknowledged' | 'local',
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  let opening: Promise<PoolClient> | undefined
  let client: PoolClient | undefined
  let reusable = false
  let disconnected = false

  const lost = () => {
    disconnected = true
  }

  try {
    client = await beforeCredentialDeadline(deadline, () => {
      opening = pool.connect()
      return opening
    })
    const connection = client
    connection.on('error', lost)
    if (phase !== 'lookup') {
      await beforeCredentialDeadline(deadline, () => connection.query('BEGIN'))
    }
    const result = await beforeCredentialDeadline(deadline, () => work(connection))
    if (phase !== 'lookup') {
      await beforeCredentialDeadline(deadline, () => connection.query('COMMIT'))
    }
    reusable = !disconnected
    return result
  } catch (error) {
    if (error instanceof ProcessingError && error.code !== 'credential_unavailable') {
      throw error
    }
    if (error instanceof CommandPayloadConflict) {
      throw new ProcessingError('payload_conflict', 409)
    }
    const code = phase === 'acknowledged' ? 'credential_outcome_unknown' : 'credential_unavailable'
    // Kept as the cause, so the route logs the damage behind this answer.
    const damage = isStoredDataFault(error) ? new StoredDataRefusal(error) : error
    throw new ProcessingError(code, 503, undefined, { cause: damage })
  } finally {
    if (!client) {
      void opening?.then(
        (late) => late.release(),
        () => undefined,
      )
    } else if (reusable) {
      client.off('error', lost)
      client.release()
    } else {
      // Closing the session rolls back an open transaction without waiting on a stalled peer.
      discardClient(client)
    }
  }
}
