import type { Pool } from 'pg'

/** The database history's identity, which a restore replaces. */
export async function readHistoryId(pool: Pool): Promise<string> {
  const row = await pool.query<{ id: string }>('SELECT id FROM public.history_identity')
  if (row.rowCount !== 1) {
    throw new Error('history_identity_missing')
  }
  return row.rows[0].id
}
