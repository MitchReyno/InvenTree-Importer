import { and, eq, inArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'
import { checkDeployment, loadRun } from './authority.ts'
import { cutoverWriterRefusal } from './cutover-policy.ts'
import {
  requireRunProfile,
  selectedAttachmentRecoveries,
  settleRun,
  type ApplyDependencies,
} from './apply.ts'
import { applyAttachments } from './attachments/attachment-apply.ts'
import { applySupportedEffects } from './effects/effects-apply.ts'
import { isEffectsPlan } from './effects/effects-plan.ts'
import { supportedVerificationOnly } from './effects/effects-recovery.ts'
import { attachmentVerificationOnly } from './attachments/attachment-recovery.ts'
import type { ExecutablePlan } from './media-plan.ts'
import { executorAttachmentRecoveries, supportedRecoveries } from './schema.ts'

type Transport = ReturnType<typeof inventoryTransport>

async function readOnly(): Promise<never> {
  throw new Error('verification_is_read_only')
}

/**
 * The transport methods verification may call. `scanOwnKey` posts to `/api/barcode/`, which
 * stores nothing on InvenTree 1.5.0 (barcode history is off), and is a `/4` link's read-back.
 */
const VERIFICATION_READS: ReadonlySet<string> = new Set([
  'currentUser',
  'currentUserRoles',
  'list',
  'matchList',
  'probe',
  'read',
  'readAttachment',
  'readPartAttachmentFile',
  'readPartAttachmentMetadata',
  'readPartImageFile',
  'readSupported',
  'scanOwnKey',
  'serverVersion',
  'verifyCandidate',
])

/** The transport's reads only; every other method, including any added later, refuses. */
export function readOnlyTransport(transport: Transport): Transport {
  const methods = Object.entries(transport).map(([name, method]) => [
    name,
    VERIFICATION_READS.has(name) ? method : readOnly,
  ])
  return Object.freeze(Object.fromEntries(methods) as Transport)
}

/** Stands in for the writer's claim, connection and witness, none of which verification holds. */
const NO_WRITER: Pick<ApplyDependencies, 'writer' | 'gate' | 'claimToken'> = {
  writer: { check: readOnly },
  gate: { requireClaim: readOnly, check: readOnly, witness: readOnly },
  claimToken: '',
}

export interface VerificationDependencies {
  pool: Pool
  /** The earlier run's own owned-fake profile; only its reads are used. */
  profile: TargetProfile
  stopped: () => boolean
}

/**
 * Whether a dispatch's selected recoveries only verify this run's effects or only its
 * attachments, as the runner decides which dispatches a verify-only runner serves.
 */
export async function verificationOnlySelection(
  client: PoolClient,
  runId: string,
  plan: ExecutablePlan,
  recoveryIds: string[],
) {
  if (plan.version !== 'bench-stock-plan/1') {
    if (await attachmentVerificationOnly(client, runId, recoveryIds)) {
      return true
    }
  }
  return isEffectsPlan(plan) && (await supportedVerificationOnly(client, runId, recoveryIds))
}

/** Every selected recovery is a verification of this run's effects or attachments. */
async function requireVerificationOnly(pool: Pool, runId: string, recoveryIds: readonly string[]) {
  if (!recoveryIds.length) {
    throw new Error('verification_only_required')
  }
  const effects = await executeDatabaseQuery(
    queryDatabase(pool)
      .select({ kind: supportedRecoveries.kind })
      .from(supportedRecoveries)
      .where(
        and(
          eq(supportedRecoveries.runId, runId),
          inArray(supportedRecoveries.id, [...recoveryIds]),
        ),
      ),
  )
  const attachments = await executeDatabaseQuery(
    queryDatabase(pool)
      .select({ kind: executorAttachmentRecoveries.kind })
      .from(executorAttachmentRecoveries)
      .where(
        and(
          eq(executorAttachmentRecoveries.runId, runId),
          inArray(executorAttachmentRecoveries.id, [...recoveryIds]),
        ),
      ),
  )
  const verifications =
    effects.every((row) => row.kind === 'verify_effect') &&
    attachments.every((row) => row.kind === 'verify_attachment')
  if (!verifications || effects.length + attachments.length !== recoveryIds.length) {
    throw new Error('verification_only_required')
  }
}

/**
 * The read-only verification entry point for an earlier effects or media run: it keeps the run's
 * original build, approval and journal, journals each read intent before sending it, and holds no
 * writer claim, advisory connection or activation. It cannot send a mutation: its transport
 * refuses every send and it has no witness to write.
 */
export async function verifyEarlierRun(
  deps: VerificationDependencies,
  runId: string,
  recoveryIds: readonly string[],
) {
  const authority = await loadRun(deps.pool, runId)
  const plan = authority.plan
  if (!isEffectsPlan(plan) && plan.version !== 'bench-media-plan/1') {
    throw new Error('verification_entry_unsupported_plan')
  }
  // Only after the switch: until then the earlier runner serves the run, writes included.
  if ((await cutoverWriterRefusal(deps.pool, plan)) !== 'earlier_build_fenced') {
    throw new Error('verification_entry_not_switched')
  }
  // Before any intent or request: reads go only to the run's own retained deployment.
  const deployment = await checkDeployment(deps.pool, plan)
  requireRunProfile(deps.profile, plan, deployment.origin)
  await requireVerificationOnly(deps.pool, runId, recoveryIds)

  const health = async () => {
    if (deps.stopped()) {
      throw new Error('verification_stopping')
    }
    // The run's own deployment must still be bound to the target's current context.
    await checkDeployment(deps.pool, plan)
  }

  await health()
  const readOnlyDeps: ApplyDependencies = {
    ...NO_WRITER,
    pool: deps.pool,
    profile: deps.profile,
    // Verification only reads; it never opens the upload store.
    stopped: deps.stopped,
  }
  const transport = readOnlyTransport(inventoryTransport(deps.profile))
  if (isEffectsPlan(plan)) {
    return applySupportedEffects(readOnlyDeps, runId, plan, recoveryIds, health, transport)
  }
  // A media plan's stock is never re-run here: only its selected attachments are verified.
  const recoveries = await selectedAttachmentRecoveries(deps.pool, recoveryIds)
  await applyAttachments(readOnlyDeps, runId, transport, recoveries, true, health)
  return settleRun(deps.pool, authority)
}
