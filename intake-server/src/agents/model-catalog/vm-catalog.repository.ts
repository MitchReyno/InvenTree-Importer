import type { Pool, PoolClient } from 'pg'
import type { AgentCatalogFailure, AgentCatalogModelDto } from '@invimport/contracts'
import type { CredentialKind } from '../credentials/credential-holds.repository.ts'

export interface VersionKey extends CredentialKind {
  version_id: string
}
export interface VersionRow extends VersionKey {
  models: AgentCatalogModelDto[] | null
  source: 'api' | 'cli' | null
  cli_version: string | null
  read_at: Date | null
  attempted_at: Date | null
  reading_since: Date | null
  failure: AgentCatalogFailure | null
  refresh_requested_at: Date | null
}

export async function versionRows(client: Pool | PoolClient) {
  const result = await client.query<VersionRow>(
    `SELECT provider,authentication,version_id,models,source,cli_version,read_at,
        attempted_at,reading_since,failure,refresh_requested_at
      FROM agent_vm_model_catalog`,
  )
  return result.rows
}

export async function beginVersionRead(pool: Pool, key: VersionKey, at: Date) {
  const result = await pool.query<{ read_seq: string }>(
    `INSERT INTO agent_vm_model_catalog AS c(provider,authentication,version_id,reading_since)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT(provider,authentication,version_id) DO UPDATE SET
       reading_since=excluded.reading_since,refresh_requested_at=NULL,read_seq=c.read_seq+1
     RETURNING read_seq`,
    [key.provider, key.authentication, key.version_id, at],
  )
  return { ...key, sequence: result.rows[0]!.read_seq }
}

export type VersionReadResult =
  | { failure: AgentCatalogFailure }
  | {
      failure: null
      source: 'api' | 'cli'
      models: AgentCatalogModelDto[]
      cliVersion: string | null
    }

export async function clearStaleVersionReads(pool: Pool) {
  await pool.query(
    `UPDATE agent_vm_model_catalog SET reading_since=NULL WHERE reading_since IS NOT NULL`,
  )
}

/** The list a read stored for its version; `models` null records that the provider lists none. */
export interface VersionList {
  failure: AgentCatalogFailure | null
  models: AgentCatalogModelDto[] | null
  source: 'api' | 'cli' | null
  cliVersion: string | null
}

export type VersionReadStart = VersionKey & { sequence: string }

/** Replaces the version's list. A later read of the same version has moved `read_seq` on. */
export async function storeVersionList(
  pool: Pool | PoolClient,
  start: VersionReadStart,
  list: VersionList,
  at: Date,
) {
  await pool.query(
    `UPDATE agent_vm_model_catalog SET reading_since=NULL,attempted_at=$5,failure=$6,
       models=$7,cli_version=$8,source=$9,read_at=$10
     WHERE provider=$1 AND authentication=$2 AND version_id=$3 AND read_seq=$4`,
    [
      start.provider,
      start.authentication,
      start.version_id,
      start.sequence,
      at,
      list.failure,
      list.models ? JSON.stringify(list.models) : null,
      list.cliVersion,
      list.source,
      list.models ? at : null,
    ],
  )
}

/** Records a failed read and leaves the version's stored list alone. */
export async function storeVersionFailure(
  pool: Pool | PoolClient,
  start: VersionReadStart,
  failure: AgentCatalogFailure,
  at: Date,
) {
  await pool.query(
    `UPDATE agent_vm_model_catalog SET reading_since=NULL,attempted_at=$5,failure=$6
     WHERE provider=$1 AND authentication=$2 AND version_id=$3 AND read_seq=$4`,
    [start.provider, start.authentication, start.version_id, start.sequence, at, failure],
  )
}

export async function requestVersionRead(client: Pool | PoolClient, key: VersionKey) {
  await client.query(
    `INSERT INTO agent_vm_model_catalog(provider,authentication,version_id,refresh_requested_at)
     VALUES ($1,$2,$3,clock_timestamp())
     ON CONFLICT(provider,authentication,version_id) DO UPDATE SET
       refresh_requested_at=excluded.refresh_requested_at`,
    [key.provider, key.authentication, key.version_id],
  )
  await client.query("SELECT pg_notify('bench_model_catalog','')")
}

/** A deleted credential's list can serve as the earlier list until a newer list exists. */
export async function pruneVersionRows(client: PoolClient, key: CredentialKind) {
  await client.query(
    `DELETE FROM agent_vm_model_catalog c
     WHERE c.provider=$1 AND c.authentication=$2 AND c.reading_since IS NULL
       AND EXISTS (SELECT 1 FROM agent_credential_hold h WHERE h.version_id=c.version_id AND h.state='deleted')
       AND (c.models IS NULL OR EXISTS (
         SELECT 1 FROM agent_vm_model_catalog newer
         WHERE newer.provider=c.provider AND newer.authentication=c.authentication
           AND newer.read_at>c.read_at))`,
    [key.provider, key.authentication],
  )
}
