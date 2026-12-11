import { and, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import type { ApplyTargetDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { loadDesignation } from '#/execution/designation.ts'
import { executorDeployments } from '#/execution/schema.ts'

/** Where approvals write, as readiness and connection status report it. Holds no secret. */
export interface ApplyTargetView {
  writes: ApplyTargetDto
  /** The designation's label; null unless the deployment is designated. */
  label: string | null
  /** The InvenTree user a designated deployment writes as. */
  writer: string | null
}

const NONE: ApplyTargetView = { writes: 'none', label: null, writer: null }

/**
 * Derives where approvals write from the deployment the API was started with: a designated
 * deployment writes to the local stack or an external server, any other deployment of this
 * target is the owned fake's, and no deployment (a read-only target) writes nowhere.
 */
export async function applyTarget(
  client: Pool | PoolClient,
  deploymentId: string | undefined,
  targetId: string,
): Promise<ApplyTargetView> {
  if (!deploymentId) {
    return NONE
  }
  const designation = await loadDesignation(client, deploymentId)
  if (designation) {
    if (designation.targetId !== targetId) {
      return NONE
    }
    return {
      writes: designation.kind === 'local' ? 'local_inventree' : 'designated_server',
      label: designation.label,
      writer: designation.writerUsername,
    }
  }
  const owned = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorDeployments.id })
      .from(executorDeployments)
      .where(
        and(eq(executorDeployments.id, deploymentId), eq(executorDeployments.targetId, targetId)),
      ),
  )
  return owned.length === 1 ? { writes: 'owned_test', label: null, writer: null } : NONE
}
