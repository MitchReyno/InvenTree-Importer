import { useEffect, useState } from 'react'
import { useServerScope, useWriteGate } from '#/context'
import { snapshots } from './snapshots'
import type { SnapshotData, SnapshotKind } from './snapshot-projections'

/**
 * The snapshot this page stored for its resource in this scope, read once when it mounts. It is
 * display-only: it never enters the query cache, so it can never verify a command.
 */
export function useRestoredSnapshot<K extends SnapshotKind>(
  kind: K,
  resourceId: string,
): SnapshotData[K] | undefined {
  const scope = useServerScope()
  const [restored] = useState(() => snapshots.read(kind, scope, resourceId))

  return restored
}

/**
 * Stores each verified read of an allowlisted resource; pass nothing until a read is verified.
 * `readId` changes with each new read, so a read of equal data still renews the snapshot's age.
 */
export function useSnapshotWriter<K extends SnapshotKind>(
  kind: K,
  resourceId: string,
  verifiedRead: SnapshotData[K] | undefined,
  readId?: number,
) {
  const scope = useServerScope()
  const gate = useWriteGate()

  // Session storage is the external system this keeps in step with the verified read. Nothing is
  // stored during a restored-history boundary, as the read describes the earlier history, or while
  // the operator has no access.
  useEffect(() => {
    if (verifiedRead !== undefined && !gate?.boundary() && gate?.blocked() !== 'no_access') {
      snapshots.write(kind, scope, resourceId, verifiedRead)
    }
  }, [kind, scope, resourceId, verifiedRead, readId, gate])
}
