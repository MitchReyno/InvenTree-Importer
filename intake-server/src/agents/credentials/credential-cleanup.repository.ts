import type { PoolClient } from 'pg'
import type { CredentialKind, HoldState } from './credential-holds.repository.ts'

export interface CleanupRow {
  version_id: string
  state: 'held' | 'released' | 'adopted' | 'retired' | 'deleting'
  expired: boolean
  age_ms: number
}

export async function cleanupRows(client: PoolClient, kind: CredentialKind) {
  const result = await client.query<CleanupRow>(
    `SELECT version_id,state,expires_at<=statement_timestamp() AS expired,
       extract(epoch FROM statement_timestamp()-changed_at)::double precision*1000 AS age_ms
     FROM agent_credential_hold WHERE provider=$1 AND authentication=$2 AND state<>'deleted'`,
    [kind.provider, kind.authentication],
  )
  return result.rows
}

export async function knownHoldIds(client: PoolClient, kind: CredentialKind) {
  const result = await client.query<{ version_id: string }>(
    `SELECT version_id FROM agent_credential_hold WHERE provider=$1 AND authentication=$2`,
    [kind.provider, kind.authentication],
  )
  return result.rows.map((row) => row.version_id)
}

/**
 * The VM lock serializes adoption, retirement and this irreversible claim. A row still held when
 * it is claimed takes `heldExpired`; every other row keeps its own mark.
 */
export async function claimDeletions(
  client: PoolClient,
  kind: CredentialKind,
  ids: string[],
  state: HoldState,
  heldExpired: boolean,
) {
  const result = await client.query<{ version_id: string }>(
    `UPDATE agent_credential_hold h SET state=$4,
       expired=CASE WHEN state='held' THEN $5 ELSE expired END,changed_at=clock_timestamp()
     WHERE provider=$1 AND authentication=$2 AND version_id=ANY($3::text[])
       AND state NOT IN ('adopted','deleted')
       AND NOT EXISTS (SELECT 1 FROM agent_credential_in_use u WHERE u.version_id=h.version_id)
     RETURNING version_id`,
    [kind.provider, kind.authentication, ids, state, heldExpired],
  )
  return result.rows
}

export async function finishDeletion(
  client: PoolClient,
  kind: CredentialKind,
  id: string,
  state: HoldState,
) {
  await client.query(
    `UPDATE agent_credential_hold SET state=$4,changed_at=clock_timestamp()
       WHERE provider=$1 AND authentication=$2 AND version_id=$3 AND state='deleting'`,
    [kind.provider, kind.authentication, id, state],
  )
}

export async function removeOldTombstones(
  client: PoolClient,
  kind: CredentialKind,
  retentionDays: number,
) {
  await client.query(
    `DELETE FROM agent_credential_hold h
      WHERE provider=$1 AND authentication=$2 AND state='deleted'
        AND changed_at<clock_timestamp()-$3::integer*interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM agent_credential_in_use u WHERE u.version_id=h.version_id)
        AND NOT EXISTS (SELECT 1 FROM agent_vm_model_catalog c WHERE c.version_id=h.version_id)`,
    [kind.provider, kind.authentication, retentionDays],
  )
}
