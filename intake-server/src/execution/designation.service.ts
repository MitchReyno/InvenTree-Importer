import type { Pool, PoolClient } from 'pg'
import { inventreeSupported } from '@invimport/contracts'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'
import { selectDesignation } from './deployments.repository.ts'
import { IdentityReadError, readCurrentUser, readServerVersion } from './server-identity.ts'
import type { Designation } from './model.ts'
export type { Designation } from './model.ts'

export async function loadDesignation(
  client: Pool | PoolClient,
  deploymentId: string,
): Promise<Designation | null> {
  const rows = await selectDesignation(client, deploymentId)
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

type Reads = ReturnType<typeof inventoryTransport>

/** The server must still run a version its capability was tested on; it may have been upgraded. */
async function requireSupportedVersion(
  reads: Reads,
  profile: TargetProfile,
  designation: Designation,
) {
  let server: Awaited<ReturnType<typeof readServerVersion>>
  try {
    server = await readServerVersion(reads, profile)
  } catch (error) {
    const tokenRefused = error instanceof IdentityReadError && error.tokenRefused
    throw new Error(tokenRefused ? 'writer_identity_unreadable' : 'server_version_unreadable', {
      cause: error,
    })
  }
  if (!inventreeSupported(designation.capability, server)) {
    throw new Error('server_version_unsupported')
  }
}

/**
 * Before a designated run writes, its server must run a supported version, and its token must
 * still authenticate as the writer bound at designation. The reads go through a read-only profile;
 * a failed read is not a match.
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
  await requireSupportedVersion(reads, profile, designation)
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
