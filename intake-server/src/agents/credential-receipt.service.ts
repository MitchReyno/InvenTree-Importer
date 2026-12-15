import type { Pool, PoolClient } from 'pg'
import { discardClient } from '#/db/database.ts'
import { CommandPayloadConflict } from '#/db/authority.ts'
import { ProcessingError } from '#/processing/model.ts'
import type { Clock } from '#/time/clock.ts'

/** The owner must discard any connection still doing work when the race expires. */
export async function beforeCredentialDeadline<T>(
  deadline: number,
  start: () => Promise<T>,
  clock: Pick<Clock, 'now'>,
) {
  const remaining = deadline - clock.now()
  if (remaining <= 0) {
    throw new ProcessingError('credential_unavailable', 503)
  }
  let timer: NodeJS.Timeout | undefined
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProcessingError('credential_unavailable', 503)), remaining)
  })
  try {
    const value = await Promise.race([start(), expiry])
    if (clock.now() >= deadline) {
      throw new ProcessingError('credential_unavailable', 503)
    }
    return value
  } finally {
    clearTimeout(timer)
  }
}

/** A late checkout never starts work. A lost COMMIT reply requires replay by the same key. */
export async function credentialReceipt<T>(
  pool: Pool,
  deadline: number,
  phase: 'lookup' | 'acknowledged' | 'local',
  work: (client: PoolClient) => Promise<T>,
  clock: Pick<Clock, 'now'>,
): Promise<T> {
  let opening: Promise<PoolClient> | undefined
  let client: PoolClient | undefined
  let reusable = false
  let disconnected = false

  const lost = () => {
    disconnected = true
  }

  try {
    client = await beforeCredentialDeadline(
      deadline,
      () => {
        opening = pool.connect()
        return opening
      },
      clock,
    )
    const connection = client
    connection.on('error', lost)
    if (phase !== 'lookup') {
      await beforeCredentialDeadline(deadline, () => connection.query('BEGIN'), clock)
    }
    const result = await beforeCredentialDeadline(deadline, () => work(connection), clock)
    if (phase !== 'lookup') {
      await beforeCredentialDeadline(deadline, () => connection.query('COMMIT'), clock)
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
    throw new ProcessingError(code, 503)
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
