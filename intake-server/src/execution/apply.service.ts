import { isEffectsPlan } from './effects/effects-plan.ts'
import { isRealServerVersion } from './effects/effects-version.ts'
import { capabilityHeldBy } from './effects/effects-capability.ts'
import { cancellationVersion } from './cancellation.service.ts'
import { applySupportedEffects } from './effects/effects-apply.service.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { applyAttachments } from './attachments/attachment-apply.service.ts'
import type { AttachmentRecovery } from './attachments/attachment-recovery.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { executorTransaction as transaction } from './transaction.ts'
import { sha256 } from '#/db/authority.ts'
import { selectApprovalPlanDigest } from './approvals.repository.ts'
import { selectAttachmentRecoveriesById } from './attachments/attachment-recoveries.repository.ts'
import { selectDeploymentOrigin } from './deployments.repository.ts'
import { releaseRunGuard, selectRunGuard } from './guards.repository.ts'
import { selectRecoveryCancelVersion, selectStockRecoveries } from './recoveries.repository.ts'
import {
  insertStockEffect,
  insertStockIntent,
  insertStockResult,
  selectStockAttempts,
} from './stock-journal.repository.ts'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'
import { loadRun, lockRun, snapshot, type RunAuthority } from './authority.service.ts'
import { stockBytes, type StockOperation } from './plan.ts'
import type { ExecutablePlan } from './media-plan.ts'
import { ExternalGate, WriterConnection } from './ownership.service.ts'
import { inventoryBody, responseObject, responsePk, stockMatches } from './response.ts'

/**
 * Test hooks between the journal's steps. `response_received` follows a supported effect's send,
 * before its result is retained: a crash there leaves a sent request with no result.
 */
export type Checkpoint =
  'before_authorize' | 'intent_committed' | 'response_received' | 'result_committed'
export interface ApplyDependencies {
  pool: Pool
  /** Only the checks and witness the apply loop calls; the read-only verifier refuses them. */
  writer: Pick<WriterConnection, 'check'>
  gate: Pick<ExternalGate, 'requireClaim' | 'check' | 'witness'>
  claimToken: string
  profile: TargetProfile
  stopped: () => boolean
  mediaStore?: BlobStore
  checkpoint?: (phase: Checkpoint, kind: string, intentId?: string) => Promise<void>
}

/** The runner's profile must name the run's retained deployment: its origin, target and context. */
export function requireRunProfile(
  profile: TargetProfile,
  plan: Pick<ExecutablePlan, 'targetId' | 'contextId' | 'capability'>,
  deploymentOrigin: string,
) {
  // A designated server runs only plans of a capability a designated profile holds.
  const kind = capabilityHeldBy(plan.capability, 'designated-inventree')
    ? 'designated-inventree'
    : 'owned-disposable'
  if (
    profile.origin !== deploymentOrigin ||
    profile.targetId !== plan.targetId ||
    profile.contextId !== plan.contextId ||
    profile.kind !== kind
  ) {
    throw new Error('apply_profile_mismatch')
  }
}

/** One serial physical child only. Callers cannot supply a URL, raw request or new approval.
 * Journal errors propagate; in particular a failed COMMIT acknowledgment NEVER leads to a send.
 */
export async function executeRun(
  deps: ApplyDependencies,
  runId: string,
  recoveryIds: readonly string[] = [],
) {
  const { pool, writer, gate, claimToken, profile } = deps
  let authority = await loadRun(pool, runId)
  const deployment = (await selectDeploymentOrigin(pool, authority))[0]
  requireRunProfile(profile, authority.plan, deployment.origin)
  if (isEffectsPlan(authority.plan) && authority.plan.purchaseOrder) {
    // Preparation can plan an order before apply can make one, and no batch can ask for one yet.
    throw new Error('order_apply_unavailable')
  }
  if (
    authority.plan.version === 'bench-media-plan/1' ||
    (isEffectsPlan(authority.plan) && authority.plan.mediaConfigured)
  ) {
    // A real server is sent approved bytes through `/api/attachment/`, never the owned media endpoint.
    const mediaSendable =
      isRealServerVersion(authority.plan.version) ||
      profile.attachmentCapability === 'owned-fake-media/1'
    if (!mediaSendable || !deps.mediaStore) {
      throw new Error('media_apply_capability_unavailable')
    }
    // All supporting bytes must be present and verified before even the first stock POST.
    for (const evidence of authority.plan.evidence) {
      const bytes = await deps.mediaStore.read(evidence.blobDigest)
      if (String(bytes.length) !== evidence.byteSize) {
        throw new Error('approved_media_size_changed')
      }
    }
  }
  const transport = inventoryTransport(profile)

  async function health() {
    if (deps.stopped()) {
      throw new Error('apply_stopping')
    }
    await gate.requireClaim(claimToken)
    await writer.check()
    await gate.check(pool, authority.plan)
  }

  await health()
  if (isEffectsPlan(authority.plan)) {
    return applySupportedEffects(deps, runId, authority.plan, recoveryIds, health)
  }

  async function request(
    operation: StockOperation,
    kind: 'get_part' | 'get_location' | 'create_stock',
    bytes: Buffer,
    recoveryId: string | null,
    send: () => Promise<Response>,
  ): Promise<{ status: number; bytes: Buffer } | null> {
    await deps.checkpoint?.('before_authorize', kind)
    await health()
    const intentId = randomUUID()
    const authorized = await transaction(pool, async (client) => {
      authority = await lockRun(client, runId)
      await health()
      if ((await snapshot(client, runId)).state === 'recovery_required') {
        return false
      }
      const guard = (await selectRunGuard(client, authority))[0]
      if (guard.activeRun !== runId) {
        throw new Error('source_not_owned')
      }
      const cancelVersion = await cancellationVersion(client, runId)
      if (cancelVersion !== '0' && !recoveryId) {
        return false
      }
      if (recoveryId) {
        const selected = await selectRecoveryCancelVersion(client, recoveryId, runId, operation)
        if (!selected.length) {
          throw new Error('recovery_authority_missing')
        }
        if (selected[0].cancelVersion.toString() !== cancelVersion) {
          return false
        }
      }
      const attempts = await selectStockAttempts(client, runId, operation, kind)
      if (
        attempts.length &&
        (!recoveryId || attempts.some((row) => row.recovery_id === recoveryId))
      ) {
        throw new Error('selected_recovery_required')
      }
      if (
        kind === 'create_stock' &&
        attempts.some((row) => row.certainty !== 'none' || row.outcome !== 'proven_not_sent')
      ) {
        throw new Error('create_not_recoverable')
      }
      await insertStockIntent(
        client,
        intentId,
        runId,
        operation,
        attempts.length + 1,
        recoveryId,
        kind,
        bytes,
      )
      return true
    })
    if (!authorized) {
      return null
    }
    await deps.checkpoint?.('intent_committed', kind, intentId)
    // A crash or lock loss after authorization is UNKNOWN, never automatically retried.
    // A positive local refusal before dispatch can be checkpointed as no effect.
    try {
      await health()
    } catch {
      await checkpoint(intentId, operation, kind, 'proven_not_sent', null, null, 'none', null)
      return null
    }
    if (kind === 'create_stock') {
      const row = (await selectApprovalPlanDigest(pool, authority))[0]
      await gate.witness(intentId, row.planDigest, sha256(bytes), authority.plan.deploymentId)
      await health()
    }
    let received: { status: number; bytes: Buffer }
    try {
      const response = await send()
      received = { status: response.status, bytes: await inventoryBody(response) }
    } catch {
      await checkpoint(
        intentId,
        operation,
        kind,
        'transport_loss',
        null,
        null,
        kind === 'create_stock' ? 'unknown' : 'none',
        null,
      )
      return null
    }
    let certainty: 'confirmed' | 'unknown' | 'none' = kind === 'create_stock' ? 'unknown' : 'none'
    let remotePk: string | null = null
    if (kind === 'create_stock') {
      try {
        const value = responseObject(received.bytes)
        // Preserve a trustworthy returned PK even if other fields are incomplete.
        remotePk = responsePk(value.pk)
        if (received.status === 201 && stockMatches(value, operation)) {
          certainty = 'confirmed'
        }
      } catch {
        /* Response alone did not establish the complete output contract. */
      }
    }
    await checkpoint(
      intentId,
      operation,
      kind,
      'response',
      received.status,
      received.bytes,
      certainty,
      remotePk,
    )
    return received
  }

  async function checkpoint(
    intentId: string,
    operation: StockOperation,
    kind: string,
    outcome: string,
    status: number | null,
    bytes: Buffer | null,
    certainty: string,
    remotePk: string | null,
  ) {
    await transaction(pool, async (client) => {
      await lockRun(client, runId)
      await insertStockResult(client, intentId, outcome, status, bytes)
      if (kind === 'create_stock') {
        await insertStockEffect(client, intentId, runId, operation, certainty, remotePk)
      }
    })
    await deps.checkpoint?.('result_committed', kind, intentId)
  }

  const selected = await selectStockRecoveries(pool, recoveryIds)
  const attachmentRecoveries =
    authority.plan.version === 'bench-media-plan/1'
      ? await selectedAttachmentRecoveries(pool, recoveryIds)
      : []
  const allSelected = [...selected, ...attachmentRecoveries]
  if (
    allSelected.length !== recoveryIds.length ||
    allSelected.some((row) => row.run_id !== runId)
  ) {
    throw new Error('recovery_scope_mismatch')
  }
  for (const operation of authority.plan.operations) {
    const recovery = selected.find((row) => row.operation_key === operation.operationKey)
    if (recoveryIds.length && !recovery) {
      continue
    }
    const current = (await snapshot(pool, runId)).operations.find(
      (row) => row.operationKey === operation.operationKey,
    )!
    if (current.certainty === 'confirmed') {
      continue
    }
    if (current.certainty === 'unknown') {
      break
    }
    const reads = [
      { kind: 'get_part' as const, pk: operation.part },
      ...(operation.location === null
        ? []
        : [{ kind: 'get_location' as const, pk: operation.location }]),
    ]
    let preconditions = true
    for (const read of reads) {
      const result = await request(
        operation,
        read.kind,
        Buffer.from(canonical(read)),
        recovery?.id ?? null,
        () => transport.read(authority.plan, read),
      )
      try {
        if (
          !result ||
          result.status !== 200 ||
          responsePk(responseObject(result.bytes).pk) !== read.pk
        ) {
          preconditions = false
          break
        }
      } catch {
        preconditions = false
        break
      }
    }
    if (!preconditions) {
      break
    }
    await request(operation, 'create_stock', stockBytes(operation), recovery?.id ?? null, () =>
      transport.sendStock(authority.plan, stockBytes(operation).toString('utf8')),
    )
    if ((await snapshot(pool, runId)).operations.some((row) => row.certainty === 'unknown')) {
      break
    }
  }
  if (authority.plan.version === 'bench-media-plan/1') {
    await applyAttachments(
      deps,
      runId,
      transport,
      attachmentRecoveries,
      recoveryIds.length > 0,
      health,
    )
  }
  return settleRun(pool, authority)
}

/** A media plan's selected attachment recoveries, by id; the caller checks their run and count. */
export async function selectedAttachmentRecoveries(
  pool: Pool,
  recoveryIds: readonly string[],
): Promise<AttachmentRecovery[]> {
  const rows = await selectAttachmentRecoveriesById(pool, recoveryIds)
  return rows.map((row) => ({ ...row, cancel_version: row.cancel_version.toString() }))
}

/** Releases the original's guard once the run has settled. */
export async function settleRun(pool: Pool, authority: RunAuthority) {
  return transaction(pool, async (client) => {
    await lockRun(client, authority.runId)
    const result = await snapshot(client, authority.runId)
    // A safe partial run may release for NEW contributions; prior operations stay pinned.
    if (result.state === 'settled_complete' || result.state === 'settled_incomplete') {
      await releaseRunGuard(client, authority)
    }
    return result
  })
}
