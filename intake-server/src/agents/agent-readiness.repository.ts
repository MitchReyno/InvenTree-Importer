import type { PoolClient } from 'pg'
import type { CaptureBinding } from '#/capture/model.ts'
import type { CredentialKind } from './credentials/credential-holds.repository.ts'

export async function recordCredentialTurn(
  client: PoolClient,
  binding: CaptureBinding,
  attemptId: string,
  turn: bigint,
  kind: CredentialKind,
  version: string,
) {
  await client.query(
    `INSERT INTO agent_attempt_credential
      (actor_id,target_id,target_context_id,attempt_id,turn_count,provider,authentication,version_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
      attemptId,
      turn,
      kind.provider,
      kind.authentication,
      version,
    ],
  )
}

/** A turn put back unsent mounted nothing a provider saw; its number is used again. */
export async function forgetCredentialTurn(client: PoolClient, attemptId: string, turn: bigint) {
  await client.query('DELETE FROM agent_attempt_credential WHERE attempt_id=$1 AND turn_count=$2', [
    attemptId,
    turn,
  ])
}

/** Stores what a settled turn showed about its credential; a turn that recorded none has no row. */
export async function updateCredentialTurnOutcome(
  client: PoolClient,
  attemptId: string,
  turn: bigint,
  outcome: CredentialTurnOutcome,
  at: Date,
) {
  await client.query(
    `UPDATE agent_attempt_credential SET outcome=$3, outcome_at=$4
      WHERE attempt_id=$1 AND turn_count=$2`,
    [attemptId, turn, outcome, at],
  )
}

export type CredentialTurnOutcome = 'accepted' | 'refused'

/** Each version's latest credential outcome, by when its turn settled, not when it started. */
export async function latestCredentialOutcomes(client: PoolClient, binding: CaptureBinding) {
  const result = await client.query<
    CredentialKind & { version_id: string; outcome: CredentialTurnOutcome }
  >(
    `SELECT DISTINCT ON (provider,authentication,version_id)
        provider,authentication,version_id,outcome
     FROM agent_attempt_credential
     WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3 AND version_id IS NOT NULL
       AND outcome IS NOT NULL
     ORDER BY provider,authentication,version_id,outcome_at DESC,started_at DESC,attempt_id DESC,
       turn_count DESC`,
    [binding.actorId, binding.targetId, binding.targetContextId],
  )
  return result.rows
}

export async function nextTokenCheck(client: PoolClient) {
  const { rows } = await client.query<{ sequence: string }>(
    "SELECT nextval('agent_token_check_order') AS sequence",
  )
  return rows[0]!.sequence
}

export async function recordTokenCheck(
  client: PoolClient,
  version: string,
  order: string,
  result: string,
) {
  await client.query(
    `INSERT INTO agent_token_check AS previous(version_id,request_order,result)
      VALUES($1,$2,$3)
      ON CONFLICT(singleton) DO UPDATE SET version_id=excluded.version_id,
      request_order=excluded.request_order,result=excluded.result
      WHERE previous.request_order<excluded.request_order`,
    [version, order, result],
  )
}

export async function tokenFailure(client: PoolClient) {
  const { rows } = await client.query<{ version_id: string; reason: 'refused' | 'missing' }>(
    "SELECT version_id,result AS reason FROM agent_token_check WHERE result IN ('refused','missing')",
  )
  return rows[0]
}
