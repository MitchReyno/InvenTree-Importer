import type { DefaultFact } from '#/agents/shared-vm/credentials/credential-versions.ts'
import type { Pool, PoolClient } from 'pg'
import type { CredentialHoldDto } from '@invimport/contracts'

export type HoldRow = Omit<CredentialHoldDto, 'checked_at' | 'expires_at'> & {
  checked_at: Date
  expires_at: Date
}

export async function credentialOwnerId(client: Pool | PoolClient): Promise<string> {
  const result = await client.query<{ owner_id: string }>(
    'SELECT owner_id::text AS owner_id FROM agent_credential_owner WHERE singleton = true',
  )
  const owner = result.rows[0]?.owner_id
  if (!owner) {
    throw new Error('credential_owner_missing')
  }
  return owner
}

/** All scopes using the paired worker serialize selection and retirement on this lock. */
export async function lockVmCredentials(client: PoolClient) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('agent-vm-credentials',0))")
}

export async function activeHolds(client: PoolClient) {
  const result = await client.query<HoldRow>(
    `SELECT h.version_id AS hold_id, h.provider, h.authentication, h.checked_at, h.expires_at,
       h.checked, h.model_count, l.models
     FROM agent_credential_hold h
     LEFT JOIN agent_credential_check_list l USING (version_id)
     WHERE h.state = 'held' AND h.expires_at > clock_timestamp()
     ORDER BY h.checked_at, h.version_id`,
  )
  return result.rows
}

/** A hold's stored state. The services decide each change; these functions only write it. */
export type HoldState = 'held' | 'released' | 'adopted' | 'retired' | 'deleting' | 'deleted'

export async function insertHold(client: PoolClient, hold: CredentialHoldDto, state: HoldState) {
  await client.query(
    `INSERT INTO agent_credential_hold
      (version_id, provider, authentication, checked_at, expires_at, checked, model_count, state)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      hold.hold_id,
      hold.provider,
      hold.authentication,
      hold.checked_at,
      hold.expires_at,
      hold.checked,
      hold.model_count,
      state,
    ],
  )
}

export async function releaseLiveHold(client: PoolClient, id: string, state: HoldState) {
  const result = await client.query(
    `UPDATE agent_credential_hold SET state=$2, changed_at=clock_timestamp()
     WHERE version_id=$1 AND state='held' AND expires_at > clock_timestamp()`,
    [id, state],
  )
  return result.rowCount === 1
}

export async function recordedHold(client: PoolClient, version: string) {
  const result = await client.query<{ state: string }>(
    'SELECT state FROM agent_credential_hold WHERE version_id=$1',
    [version],
  )
  return result.rows[0]
}

export interface CredentialKind {
  provider: CredentialHoldDto['provider']
  authentication: CredentialHoldDto['authentication']
}

export interface CredentialResolution extends CredentialKind {
  version_id: string | null
  selected: boolean
  at?: Date
}

export async function credentialResolutions(client: PoolClient) {
  const result = await client.query<CredentialResolution>(
    `SELECT provider,authentication,version_id,true AS selected,changed_at AS at FROM agent_credential_in_use
     UNION ALL
     SELECT provider,authentication,version_id,false AS selected,observed_at AS at FROM agent_credential_observed_default d
     WHERE NOT EXISTS (
       SELECT 1 FROM agent_credential_in_use u
       WHERE u.provider=d.provider AND u.authentication=d.authentication
     )`,
  )
  return result.rows
}

export async function holdStates(client: PoolClient, versions: string[]) {
  const result = await client.query<
    CredentialKind & { version_id: string; state: string; expired: boolean }
  >(
    `SELECT provider,authentication,version_id,state,
        expired OR (state='held' AND expires_at <= clock_timestamp()) AS expired
     FROM agent_credential_hold WHERE version_id=ANY($1::text[])`,
    [versions],
  )
  return result.rows
}

export async function adoptHold(
  client: PoolClient,
  kind: CredentialKind,
  id: string,
  state: HoldState,
) {
  const result = await client.query(
    `UPDATE agent_credential_hold SET state=$4, changed_at=clock_timestamp()
     WHERE provider=$1 AND authentication=$2 AND version_id=$3
       AND state='held' AND expires_at > clock_timestamp()`,
    [kind.provider, kind.authentication, id, state],
  )
  return result.rowCount === 1
}

export async function retireCredential(
  client: PoolClient,
  previous: CredentialResolution,
  state: HoldState,
) {
  const result = await client.query(
    `UPDATE agent_credential_hold
     SET state = $4, changed_at = clock_timestamp()
     WHERE provider = $1 AND authentication = $2 AND version_id = $3
       AND state IN ('adopted', 'retired')`,
    [previous.provider, previous.authentication, previous.version_id, state],
  )
  return result.rowCount === 1
}

export async function selectCredentialVersion(
  client: PoolClient,
  kind: CredentialKind,
  id: string | null,
) {
  await client.query(
    `INSERT INTO agent_credential_in_use (provider,authentication,version_id)
     VALUES ($1,$2,$3)
     ON CONFLICT (provider,authentication) DO UPDATE SET
       version_id=excluded.version_id,changed_at=clock_timestamp()`,
    [kind.provider, kind.authentication, id],
  )
}

/** Absence keeps the guest default. An explicit null forbids starting a lane. */
export async function dispatchVersion(pool: Pool, kind: CredentialKind) {
  const result = await pool.query<{ version_id: string | null }>(
    `SELECT version_id FROM agent_credential_in_use WHERE provider=$1 AND authentication=$2`,
    [kind.provider, kind.authentication],
  )
  return result.rows[0]?.version_id
}

export async function nextObserver(pool: Pool) {
  const result = await pool.query<{ observer: string }>(
    "SELECT nextval('agent_credential_observer') AS observer",
  )
  return BigInt(result.rows[0]!.observer)
}

export interface ObservedDefault {
  epoch: string
  generation: string
  request_order: string
}

/** Inserts the first observation of a kind; false when the kind already has one. */
export async function insertObservedDefault(
  client: PoolClient,
  kind: CredentialKind,
  fact: DefaultFact,
  order: bigint,
) {
  const result = await client.query(
    `INSERT INTO agent_credential_observed_default
      (provider,authentication,version_id,epoch,generation,request_order)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (provider,authentication) DO NOTHING`,
    [kind.provider, kind.authentication, fact.version_id, fact.epoch, fact.generation, order],
  )
  return result.rowCount === 1
}

/** Holds the kind's row until the transaction ends, so two replies cannot cross. */
export async function lockObservedDefault(client: PoolClient, kind: CredentialKind) {
  const result = await client.query<ObservedDefault>(
    `SELECT epoch,generation::text AS generation,request_order::text AS request_order
     FROM agent_credential_observed_default
     WHERE provider=$1 AND authentication=$2 FOR UPDATE`,
    [kind.provider, kind.authentication],
  )
  return result.rows[0]
}

export async function replaceObservedDefault(
  client: PoolClient,
  kind: CredentialKind,
  fact: DefaultFact,
  order: bigint,
) {
  await client.query(
    `UPDATE agent_credential_observed_default
     SET version_id=$3,epoch=$4,generation=$5,request_order=$6,observed_at=clock_timestamp()
     WHERE provider=$1 AND authentication=$2`,
    [kind.provider, kind.authentication, fact.version_id, fact.epoch, fact.generation, order],
  )
}

/** A restored database is another owner: it must not delete its source's versions in a shared VM. */
export async function replaceCredentialOwner(client: PoolClient) {
  await client.query(
    'ALTER TABLE agent_credential_owner DISABLE TRIGGER agent_credential_owner_immutable',
  )
  await client.query('UPDATE agent_credential_owner SET owner_id=gen_random_uuid()')
  await client.query(
    'ALTER TABLE agent_credential_owner ENABLE TRIGGER agent_credential_owner_immutable',
  )
}
