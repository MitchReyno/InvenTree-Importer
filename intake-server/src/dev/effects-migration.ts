import type { Pool } from 'pg'

export async function migrateDevEffects(
  _pool: Pool,
  _root: string,
  _options: { enabled: boolean },
): Promise<'migrated' | 'current'> {
  throw new Error('not_implemented')
}
