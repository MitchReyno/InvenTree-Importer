import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import { canonical } from '@invimport/contracts/json'

import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'

import { checkDeployment, lockRun } from './authority.service.ts'
import { resolvedStockOperation } from './effects/effects-output.service.ts'
import { inventoryBody, responseObject, responsePk, stockMatches } from './response.ts'
import {
  insertStockReadIntent,
  insertStockReadResult,
  insertStockVerification,
  selectKnownStockAttempts,
  selectStockReadAttempts,
} from './stock-journal.repository.ts'
import { executorTransaction } from './transaction.ts'

/** Explicit selected ORIGINAL confirmed-output read. No writable closure, barcode search,
 * guessed attribution, unknown-create adoption or replacement/replenishment permission.
 * T04 owns user/object authorization before invoking this server-internal seam.
 */
export async function verifyKnownStock(
  pool: Pool,
  profile: TargetProfile,
  input: { runId: string; operationKey: string; actorId: string },
) {
  const intentId = randomUUID()
  const retained = await executorTransaction(pool, async (client) => {
    const authority = await lockRun(client, input.runId)
    if (input.actorId !== authority.actorId) {
      throw new Error('verification_actor_mismatch')
    }
    const operation = authority.plan.operations.find(
      (value) => value.operationKey === input.operationKey,
    )
    const deployment = await checkDeployment(client, authority.plan)
    if (
      !operation ||
      deployment.origin !== profile.origin ||
      profile.targetId !== authority.plan.targetId ||
      profile.contextId !== authority.plan.contextId
    ) {
      throw new Error('verification_binding_mismatch')
    }
    // Start at intents: an unresolved attempt must not disappear through an inner join.
    const attempts = await selectKnownStockAttempts(client, input)
    const confirmed = attempts.filter((value) => value.certainty === 'confirmed')
    if (confirmed.length !== 1) {
      throw new Error('known_output_required')
    }
    const effect = confirmed[0]
    if (!effect.remote_pk || effect.outcome !== 'response' || effect.status !== 201) {
      throw new Error('known_output_required')
    }
    // Selected recovery may follow positively checkpointed local refusals only.
    // Any other create history remains ambiguous or conflicting, never verification authority.
    const earlierNoEffects = attempts
      .filter((value) => value.intent_id !== effect.intent_id)
      .every(
        (value) =>
          value.attempt < effect.attempt &&
          value.outcome === 'proven_not_sent' &&
          value.certainty === 'none' &&
          value.remote_pk === null &&
          value.status === null &&
          value.response_bytes === null,
      )
    if (!earlierNoEffects) {
      throw new Error('known_output_required')
    }
    const bytes = Buffer.from(canonical({ kind: 'get_stock', pk: effect.remote_pk }))
    const counts = await selectStockReadAttempts(client, input)
    const attempt = counts[0].count + 1
    await insertStockReadIntent(client, intentId, input, attempt, 'get_stock', bytes)
    return {
      authority,
      operation,
      effect: { intent_id: effect.intent_id, remote_pk: effect.remote_pk },
    }
  })
  // Even if caller supplied a writable profile, this verifier retains ONLY the read closure.
  const { read } = inventoryTransport({ ...profile, kind: 'protected-read-only' })
  let bytes: Buffer | null = null
  let status: number | null = null
  let outcome: 'matches' | 'missing_or_changed' | 'unavailable' = 'unavailable'
  try {
    const response = await read(retained.authority.plan, {
      kind: 'get_stock',
      pk: retained.effect.remote_pk,
    })
    status = response.status
    bytes = await inventoryBody(response)
  } catch {
    bytes = null
    status = null
  }
  try {
    if (status === 404) {
      outcome = 'missing_or_changed'
    } else if (status === 200 && bytes) {
      const value = responseObject(bytes)
      outcome =
        responsePk(value.pk) === retained.effect.remote_pk &&
        stockMatches(
          value,
          await resolvedStockOperation(
            pool,
            input.runId,
            retained.authority.plan,
            retained.operation,
          ),
        )
          ? 'matches'
          : 'missing_or_changed'
    }
  } catch {
    /* Keep the actual malformed response as evidence, not a fake transport loss. */
  }
  await executorTransaction(pool, async (client) => {
    await lockRun(client, input.runId)
    await insertStockReadResult(
      client,
      intentId,
      status === null ? 'transport_loss' : 'response',
      status,
      bytes,
    )
    await insertStockVerification(client, intentId, retained, input, outcome)
  })
  return { intentId, remotePk: retained.effect.remote_pk, outcome }
}
