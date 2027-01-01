import type { QueryFamily } from './live-relevance'

export interface ServerScope {
  origin: string
  actorId: string
  targetId: string
  targetContextId: string
  /** The database history the scope's state belongs to; persisted snapshots are tagged with it. */
  historyId?: string
}

/** The scope prefix alone, which matches every read in the scope. */
export function serverQueryKey(scope: ServerScope): readonly [string, ...string[]]
/** One family's read; `live-relevance.ts` classifies every family for live updates. */
export function serverQueryKey(
  scope: ServerScope,
  family: QueryFamily,
  ...resourceIds: string[]
): readonly [string, ...string[]]

export function serverQueryKey(scope: ServerScope, ...resourceIds: string[]) {
  return [
    'intake',
    scope.origin,
    scope.actorId,
    scope.targetId,
    scope.targetContextId,
    ...resourceIds,
  ] as const
}

export function serverScopeIdentity(scope: ServerScope) {
  return JSON.stringify(serverQueryKey(scope))
}
