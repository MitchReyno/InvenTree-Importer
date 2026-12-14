import type { Pool, PoolClient } from 'pg'
import { eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'
import { deploymentDesignations, executorDeployments } from './schema.ts'
import { readCurrentUser } from './server-identity.ts'

export interface Designation {
  deploymentId: string
  targetId: string
  contextId: string
  origin: string
  capability: string
  kind: string
  label: string
  writerUsername: string
  writerUserId: string
  apiVersion: number
}

export async function loadDesignation(
  client: Pool | PoolClient,
  deploymentId: string,
): Promise<Designation | null> {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        deploymentId: deploymentDesignations.deploymentId,
        targetId: deploymentDesignations.targetId,
        contextId: deploymentDesignations.contextId,
        origin: executorDeployments.origin,
        capability: executorDeployments.capability,
        kind: deploymentDesignations.kind,
        label: deploymentDesignations.label,
        writerUsername: deploymentDesignations.writerUsername,
        writerUserId: deploymentDesignations.writerUserId,
        apiVersion: deploymentDesignations.apiVersion,
      })
      .from(deploymentDesignations)
      .innerJoin(
        executorDeployments,
        eq(executorDeployments.id, deploymentDesignations.deploymentId),
      )
      .where(eq(deploymentDesignations.deploymentId, deploymentId)),
  )
  return rows[0] ?? null
}

/**
 * A designated runner profile must name its deployment's designation exactly: origin, target,
 * context and capability. Only then does it gain the designated origin the transport writes to.
 */
export async function bindDesignatedProfile(
  pool: Pool,
  deploymentId: string,
  profile: TargetProfile,
): Promise<TargetProfile> {
  if (profile.kind !== 'designated-inventree') {
    return profile
  }
  const designation = await loadDesignation(pool, deploymentId)
  const matches =
    designation !== null &&
    designation.origin === profile.origin &&
    designation.targetId === profile.targetId &&
    designation.contextId === profile.contextId &&
    designation.capability === profile.effectsCapability
  if (!matches) {
    throw new Error('apply_runner_profile_refused')
  }
  return { ...profile, designatedOrigin: designation.origin }
}

/**
 * Before a designated run writes, its token must still authenticate as the writer bound at
 * designation. The read goes through a read-only profile; a failed read is not a match.
 */
export async function requireDesignatedWriter(
  pool: Pool,
  deploymentId: string,
  profile: TargetProfile,
  send?: typeof fetch,
) {
  if (profile.kind !== 'designated-inventree') {
    return
  }
  const designation = await loadDesignation(pool, deploymentId)
  if (!designation || designation.origin !== profile.origin) {
    throw new Error('apply_runner_profile_refused')
  }
  // A reply that echoes the token is refused as unreadable, so the token never reaches an error.
  const reads = inventoryTransport(
    { ...profile, kind: 'protected-read-only', protectedOrigins: [profile.origin] },
    send,
    { refuseEcho: true },
  )
  let user: Awaited<ReturnType<typeof readCurrentUser>>
  try {
    user = await readCurrentUser(reads, profile)
  } catch (error) {
    throw new Error('writer_identity_unreadable', { cause: error })
  }
  if (user.userId !== designation.writerUserId || user.username !== designation.writerUsername) {
    throw new Error('writer_identity_changed')
  }
}
