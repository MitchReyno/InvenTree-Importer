import type { PoolClient } from 'pg'
import { DecodeError } from '@invimport/contracts/json'
import { selectCancelVersion, selectRecoverySelectionVersions } from './recoveries.repository.ts'

export async function cancellationVersion(client: PoolClient, runId: string): Promise<string> {
  const rows = await selectCancelVersion(client, runId)
  // No cancellation yet is version 0.
  return rows[0].version ?? '0'
}

/**
 * Whether a cancellation revokes a dispatch: a start (no selected recoveries) by any
 * cancellation, a recovery by one recorded after its recoveries were selected. A selection the run
 * does not hold is a binding fault, not a revocation.
 */
export async function selectionRevoked(
  client: PoolClient,
  runId: string,
  recoveryIds: readonly string[],
): Promise<boolean> {
  const current = await cancellationVersion(client, runId)
  if (!recoveryIds.length) {
    return current !== '0'
  }
  const selected = await selectRecoverySelectionVersions(client, runId, recoveryIds)
  if (selected.length !== recoveryIds.length) {
    throw new DecodeError('manual_dispatch_binding_mismatch')
  }
  return selected.some((row) => row.version !== current)
}
