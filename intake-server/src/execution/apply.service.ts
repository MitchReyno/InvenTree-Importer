import { capabilityHeldBy } from './effects/effects-capability.ts'
import { applySupportedEffects } from './effects/effects-apply.service.ts'
import type { EffectsPlan } from './effects/effects-plan.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import type { Pool } from 'pg'
import { selectDeploymentOrigin } from './deployments.repository.ts'
import { releaseRunGuard } from './guards.repository.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { loadRun, lockRun, snapshot, type RunAuthority } from './authority.service.ts'
import { executorTransaction as transaction } from './transaction.ts'
import type { ExternalGate, WriterConnection } from './ownership.service.ts'

/**
 * Test hooks between the journal's steps. `response_received` follows a supported effect's send,
 * before its result is retained: a crash there leaves a sent request with no result.
 */
export type Checkpoint =
  'before_authorize' | 'intent_committed' | 'response_received' | 'result_committed'
export interface ApplyDependencies {
  pool: Pool
  /** Only the checks and witness the apply loop calls. */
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
  plan: Pick<EffectsPlan, 'targetId' | 'contextId' | 'capability'>,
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
  const authority = await loadRun(pool, runId)
  const deployment = (await selectDeploymentOrigin(pool, authority))[0]
  requireRunProfile(profile, authority.plan, deployment.origin)
  if (authority.plan.mediaConfigured) {
    if (!deps.mediaStore) {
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

  async function health() {
    if (deps.stopped()) {
      throw new Error('apply_stopping')
    }
    await gate.requireClaim(claimToken)
    await writer.check()
    await gate.check(pool, authority.plan)
  }

  await health()
  return applySupportedEffects(deps, runId, authority.plan, recoveryIds, health)
}

/** Releases the original's guard once the run has settled. */
export async function settleRun(pool: Pool, authority: Pick<RunAuthority, 'runId' | 'plan'>) {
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
