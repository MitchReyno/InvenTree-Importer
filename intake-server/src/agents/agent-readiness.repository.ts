import type { PoolClient } from 'pg'
import type { SessionFailureDto } from '@invimport/contracts'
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

/** Every recorded credential turn of the scope, latest first within its version. */
export async function credentialTurns(client: PoolClient, binding: CaptureBinding) {
  const result = await client.query<
    CredentialKind & {
      version_id: string
      diagnostic: SessionFailureDto | null
      turn_count: string
      session_turn_count: string
      session_state: string | null
    }
  >(
    `SELECT c.provider,c.authentication,c.version_id,f.diagnostic,c.turn_count::text,
        s.turn_count::text AS session_turn_count,s.session_state
     FROM agent_attempt_credential c
     JOIN agent_session s ON s.attempt_id=c.attempt_id
     LEFT JOIN agent_session_failure f ON f.attempt_id=c.attempt_id AND f.turn_count=c.turn_count
     WHERE c.actor_id=$1 AND c.target_id=$2 AND c.target_context_id=$3 AND c.version_id IS NOT NULL
     ORDER BY c.provider,c.authentication,c.version_id,c.started_at DESC,c.attempt_id DESC,c.turn_count DESC`,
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
