import { and, eq, ne, notInArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { isEffectsPlan } from './effects/effects-plan.ts'
import { supportedStates } from './effects/effects-state.ts'
import { loadRun, snapshot } from './authority.ts'
import {
  boundClaimRoot,
  claimLocationVisible,
  lockTarget,
  retainedDeploymentExists,
  targetCutover,
  writerClaimHeld,
} from './cutover-policy.ts'
import {
  effectsCutovers,
  effectsSwitches,
  executorApprovals,
  executorDeployments,
  executorRuns,
  runRetirements,
} from './schema.ts'
import { reconcileWitnesses } from './ownership.ts'
import { executorTransaction } from './transaction.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/**
 * The effects cutover moves a target's writes from its earlier deployments to one
 * `owned-fake-effects/3` deployment. It is a trusted operation in two steps: the fence refuses
 * new earlier-build approvals, and the switch is recorded only once no earlier writer can run.
 * Neither step writes the external activation; trusted provisioning replaces it after the switch.
 */
export type CutoverBlockerReason =
  | 'queued'
  | 'dispatch_active'
  | 'write_recovery_offered'
  | 'recovery_required'
  | 'writer_claim_held'
  | 'claim_location_unavailable'
  | 'claim_location_unbound'

export interface CutoverBlocker {
  runId: string | null
  reason: CutoverBlockerReason
}

export class CutoverBlockedError extends IntakeError {
  readonly code = 'cutover_blocked'

  constructor(readonly blockers: CutoverBlocker[]) {
    super('cutover_blocked')
  }
}

/** Run ids of the target whose dispatch is queued or running, read by the dispatch owner. */
export type ActiveDispatches = (client: PoolClient, targetId: string) => Promise<string[]>

type RetirementReason = 'unattributable_unknown' | 'unverifiable_unknown'
type RunFinding = CutoverBlockerReason | { retire: RetirementReason } | null

/**
 * Classifies one earlier run from its journal: verification-only and settled runs don't block,
 * a write still offered, an unknown with several attributed records, or a verification that would
 * then offer a pending write does, and an unknown that nothing can settle is retired: one with no
 * attributed record, or a stock or media plan's stock create, which has no verifier.
 */
async function earlierRunFinding(client: PoolClient, runId: string): Promise<RunFinding> {
  const authority = await loadRun(client, runId)
  const journal = await snapshot(client, runId)
  if (journal.state === 'queued') {
    return 'queued'
  }
  if (journal.state === 'settled_complete') {
    return null
  }
  const recoveryRequired = journal.state === 'recovery_required'
  const states = isEffectsPlan(authority.plan)
    ? await supportedStates(client, runId, authority.plan)
    : []
  const resumable = isEffectsPlan(authority.plan)
    ? states.some(
        (state) => state.certainty === 'none' && !state.conflict && !state.dependencyUnconfirmed,
      )
    : journal.operations.some((operation) => operation.certainty === 'none')
  const repairable = journal.attachments.some((attachment) => {
    const stock = journal.operations.find(
      (operation) => operation.operationKey === attachment.stockOperationKey,
    )
    return stock?.certainty === 'confirmed' && attachment.certainty === 'none'
  })
  if (!recoveryRequired && (resumable || repairable)) {
    return 'write_recovery_offered'
  }
  if (!recoveryRequired) {
    return null
  }
  // An untouched attachment whose stock create one verification can confirm is offered for repair
  // only after that verification.
  const unlockableAttachment = journal.attachments.some(
    (attachment) =>
      attachment.certainty === 'none' &&
      states.some(
        (state) =>
          state.operationKey === attachment.stockOperationKey &&
          state.certainty === 'unknown' &&
          state.remotePks.length === 1,
      ),
  )
  // Verification would offer a pending write only after the switch had fenced it out.
  const pendingWrite = resumable || repairable || unlockableAttachment
  if (!isEffectsPlan(authority.plan)) {
    const unknown = journal.operations.filter((operation) => operation.certainty === 'unknown')
    if (unknown.length) {
      return {
        retire: unknown.every((operation) => operation.remotePk)
          ? 'unverifiable_unknown'
          : 'unattributable_unknown',
      }
    }
    return pendingWrite ? 'recovery_required' : null
  }
  const unknownPkCounts = states
    .filter((state) => state.certainty === 'unknown')
    .map((state) => state.remotePks.length)
  if (unknownPkCounts.some((count) => count > 1)) {
    return 'recovery_required'
  }
  // Nothing behind an unattributable unknown can resume, so no later write is pending.
  if (unknownPkCounts.some((count) => count === 0)) {
    return { retire: 'unattributable_unknown' }
  }
  return pendingWrite ? 'recovery_required' : null
}

async function earlierRunIds(client: PoolClient, targetId: string, build: string) {
  const retired = queryDatabase(client).select({ runId: runRetirements.runId }).from(runRetirements)
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .innerJoin(executorDeployments, eq(executorDeployments.id, executorApprovals.deploymentId))
      .where(
        and(
          eq(executorRuns.targetId, targetId),
          ne(executorDeployments.build, build),
          notInArray(executorRuns.id, retired),
        ),
      )
      .orderBy(executorRuns.id),
  )
  return rows.map((row) => row.id)
}

/**
 * Records the switch under the target lock once no earlier run is queued, dispatched, offering a
 * write or uncertain beyond verification, and the host writer claim in the target's bound claim
 * directory is released. Runs nothing can
 * settle are retired in the same transaction. Repeating a recorded switch returns it unchanged.
 */
export async function switchEffectsDeployment(
  pool: Pool,
  input: { cutoverId: string; activeDispatches: ActiveDispatches; claimRoot?: string },
) {
  return executorTransaction(pool, async (client) => {
    const cutover = (
      await executeDatabaseQuery(
        queryDatabase(client)
          .select()
          .from(effectsCutovers)
          .where(eq(effectsCutovers.id, input.cutoverId)),
      )
    )[0]
    if (!cutover) {
      throw new Error('cutover_missing')
    }
    await lockTarget(client, cutover.targetId)
    // A caller that will publish to a gate names it, so a switch never lands for another one.
    if (
      input.claimRoot !== undefined &&
      (await boundClaimRoot(client, cutover.targetId)) !== input.claimRoot
    ) {
      throw new Error('claim_location_changed')
    }
    const recorded = await targetCutover(client, cutover.targetId)
    if (recorded?.switchedAt) {
      return { cutoverId: cutover.id, retiredRunIds: await retiredBy(client, cutover.id) }
    }
    const blockers: CutoverBlocker[] = []
    const dispatched = new Set(await input.activeDispatches(client, cutover.targetId))
    const retire: { runId: string; reason: RetirementReason }[] = []
    for (const runId of await earlierRunIds(client, cutover.targetId, cutover.build)) {
      if (dispatched.has(runId)) {
        blockers.push({ runId, reason: 'dispatch_active' })
        continue
      }
      const finding = await earlierRunFinding(client, runId)
      if (finding && typeof finding === 'object') {
        retire.push({ runId, reason: finding.retire })
      } else if (finding) {
        blockers.push({ runId, reason: finding })
      }
    }
    // Checked last, under the lock: no new earlier dispatch can be created while it is held. A
    // deployment from before the claim location registers none by writing, so an unknown location
    // fails closed until the trusted bind names its gate.
    const claimRoot = await boundClaimRoot(client, cutover.targetId)
    if (!claimRoot && (await retainedDeploymentExists(client, cutover.targetId))) {
      blockers.push({ runId: null, reason: 'claim_location_unbound' })
    }
    // A gate this process can't see is not an empty one.
    if (claimRoot && !(await claimLocationVisible(claimRoot))) {
      blockers.push({ runId: null, reason: 'claim_location_unavailable' })
    } else if (claimRoot && (await writerClaimHeld(claimRoot))) {
      blockers.push({ runId: null, reason: 'writer_claim_held' })
    }
    if (blockers.length) {
      throw new CutoverBlockedError(blockers)
    }
    // An earlier writer may have drained since the caller checked the gate; with its claim released,
    // the journal it left must still be one the next writer accepts.
    if (input.claimRoot !== undefined) {
      await reconcileWitnesses(client, input.claimRoot).catch((error: unknown) => {
        throw new Error('claim_location_witnesses_refused', { cause: error })
      })
    }
    for (const { runId, reason } of retire) {
      await executeDatabaseQuery(
        queryDatabase(client)
          .insert(runRetirements)
          .values({ runId, cutoverId: cutover.id, reason }),
      )
    }
    await executeDatabaseQuery(
      queryDatabase(client).insert(effectsSwitches).values({ cutoverId: cutover.id }),
    )
    return { cutoverId: cutover.id, retiredRunIds: retire.map((run) => run.runId) }
  })
}

async function retiredBy(client: PoolClient, cutoverId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ runId: runRetirements.runId })
      .from(runRetirements)
      .where(eq(runRetirements.cutoverId, cutoverId))
      .orderBy(runRetirements.runId),
  )
  return rows.map((row) => row.runId)
}
