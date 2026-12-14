import type { Pool, PoolClient } from 'pg'

export async function readHistoryIdentity(pool: Pool) {
  return pool.query<{ id: string }>('SELECT id FROM public.history_identity')
}

/** A restored database is another history. */
export async function replaceHistoryIdentity(client: PoolClient) {
  return client.query('UPDATE public.history_identity SET id=gen_random_uuid()')
}
