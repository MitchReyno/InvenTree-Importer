import type { Pool, PoolClient } from 'pg'
import { transaction } from './database.ts'
import { readTransaction } from './read-transaction.ts'

/**
 * Runs an idempotent command whose answer is the state it leaves, which can be larger than a
 * retained answer may be. `command` calls `applied` once it has made its change, and retains only
 * a short receipt. A replay makes no change, so it is answered with the state as it is by then.
 *
 * The first answer is read inside the command, so a change whose state can't be read isn't saved.
 */
export async function answeredByRead<T>(
  pool: Pool,
  read: (client: PoolClient) => Promise<T>,
  command: (client: PoolClient, applied: () => Promise<void>) => Promise<unknown>,
): Promise<T> {
  let answer: { state: T } | undefined
  await transaction(pool, (client) =>
    command(client, async () => {
      answer = { state: await read(client) }
    }),
  )
  return answer ? answer.state : readTransaction(pool, read)
}
