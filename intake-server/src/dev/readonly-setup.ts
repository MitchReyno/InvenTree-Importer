import { createHash } from 'node:crypto'
import { provisionNamespace } from './namespace.ts'
import { createRetainedDatabase } from './retained-database.ts'
import type { LocalDevState, ReadOnlyDevState } from './state.ts'
import type { DevelopmentTarget } from './target.ts'

type ReadTarget = Extract<DevelopmentTarget, { kind: 'read-only' | 'local-inventree' }>

/** Provision only local app authority. No target token, network read or apply deployment. */
export async function readonlyState(
  root: string,
  admin: URL,
  target: ReadTarget,
  instanceId: string | undefined,
): Promise<ReadOnlyDevState | LocalDevState> {
  const db = await createRetainedDatabase(admin)
  try {
    const common = await provisionNamespace(db, root, {
      profile: 'protected-read-only',
      // A reset local instance is a different target context.
      contextHash: createHash('sha256')
        .update(JSON.stringify(target.kind === 'local-inventree' ? { target, instanceId } : target))
        .digest(),
    })
    if (target.kind === 'local-inventree') {
      if (!instanceId) {
        throw new Error('local_inventree_instance_required')
      }
      return { version: 3, instanceId, target, ...common }
    }
    return { version: 2, target, ...common }
  } finally {
    await db.close()
  }
}
