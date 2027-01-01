import type { Pool, PoolClient } from 'pg'
import type { AgentCatalogModelDto } from '@invimport/contracts'
import type { CredentialKind } from './credential-holds.repository.ts'

/** Written once, by the worker, before it replies to the check that listed these models. */
export async function insertCheckList(
  client: Pool | PoolClient,
  kind: CredentialKind,
  versionId: string,
  models: AgentCatalogModelDto[],
) {
  await client.query(
    `INSERT INTO agent_credential_check_list (version_id, provider, authentication, models)
     VALUES ($1,$2,$3,$4) ON CONFLICT (version_id) DO NOTHING`,
    [versionId, kind.provider, kind.authentication, JSON.stringify(models)],
  )
}

export async function checkList(client: Pool | PoolClient, versionId: string) {
  const result = await client.query<{ models: AgentCatalogModelDto[] }>(
    'SELECT models FROM agent_credential_check_list WHERE version_id=$1',
    [versionId],
  )
  return result.rows[0]?.models ?? null
}

/**
 * Publishes a just-adopted version's checked list as its catalogue row, read when it was checked.
 * No read of that version can be under way, since it was held until this transaction.
 */
export async function publishCheckList(
  client: PoolClient,
  kind: CredentialKind,
  versionId: string,
) {
  await client.query(
    `INSERT INTO agent_vm_model_catalog AS c (provider, authentication, version_id, models, source, read_at)
     SELECT l.provider, l.authentication, l.version_id, l.models, 'api', h.checked_at
       FROM agent_credential_check_list l
       JOIN agent_credential_hold h USING (version_id)
      WHERE l.version_id=$3 AND l.provider=$1 AND l.authentication=$2
     ON CONFLICT (provider, authentication, version_id) DO UPDATE
       SET models=EXCLUDED.models, source=EXCLUDED.source, read_at=EXCLUDED.read_at
       WHERE c.read_at IS NULL OR c.read_at < EXCLUDED.read_at`,
    [kind.provider, kind.authentication, versionId],
  )
}

/**
 * A list goes with its hold record, or ten minutes after it was written when no hold names it: the
 * API records a hold within its request's deadline, so such a list can never get one.
 */
export async function removeSpentCheckLists(client: Pool | PoolClient) {
  await client.query(
    `DELETE FROM agent_credential_check_list l
      WHERE EXISTS (SELECT 1 FROM agent_credential_hold h
                     WHERE h.version_id=l.version_id AND h.state='deleted')
         OR (written_at < clock_timestamp() - interval '10 minutes'
             AND NOT EXISTS (SELECT 1 FROM agent_credential_hold h WHERE h.version_id=l.version_id))`,
  )
}
