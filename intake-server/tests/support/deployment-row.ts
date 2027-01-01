import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'

export const DEPLOYMENT = {
  deploymentId: testId('b', 2),
  targetId: testId('b', 3),
  contextId: testId('b', 4),
  origin: 'http://127.0.0.1:4320',
}

/** One deployment with its target, by the names `selectDeploymentWithTarget` gives them. */
export const deploymentRow = {
  id: DEPLOYMENT.deploymentId,
  epoch: testId('b', 5),
  target_id: DEPLOYMENT.targetId,
  context_id: DEPLOYMENT.contextId,
  origin: DEPLOYMENT.origin,
  continuity: 'kept',
  build: 'bench-effects/5',
  capability: 'owned-fake-effects/5',
  revision: 3n,
  current_context_id: DEPLOYMENT.contextId,
  profile: 'owned-disposable',
}

/** A database that finds `row` only by its own deployment, target and context. */
export function deploymentClient(row: typeof deploymentRow) {
  const key = [row.id, row.target_id, row.context_id]
  return fakePool([
    {
      match: /from "executor_deployment" inner join "target"/,
      reply: (values) =>
        key.every((value, index) => value === values[index])
          ? [Object.values({ ...row, revision: row.revision.toString() })]
          : [],
    },
  ]).pool as unknown as PoolClient
}
