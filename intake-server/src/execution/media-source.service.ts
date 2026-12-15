import type { PoolClient } from 'pg'

import { selectDeploymentWithTarget } from './deployments.repository.ts'
import { MEDIA_CAPABILITY, MEDIA_EXECUTOR_BUILD } from './media-plan.ts'
import type { StockDeployment } from './source.service.ts'

export interface MediaDeployment extends Omit<StockDeployment, 'build' | 'capability'> {
  build: typeof MEDIA_EXECUTOR_BUILD
  capability: typeof MEDIA_CAPABILITY
}

export async function mediaDeployment(
  client: PoolClient,
  input: { deploymentId: string; targetId: string; contextId: string; origin: string },
): Promise<MediaDeployment | null> {
  const result = await selectDeploymentWithTarget(client, input)
  const deployment = result[0]
  if (!deployment) {
    return null
  }
  const sameTarget =
    deployment.origin === input.origin && deployment.current_context_id === input.contextId
  const qualifiedMedia =
    deployment.profile === 'owned-disposable' &&
    deployment.build === MEDIA_EXECUTOR_BUILD &&
    deployment.capability === MEDIA_CAPABILITY
  if (!sameTarget || !qualifiedMedia) {
    return null
  }
  return {
    deploymentId: deployment.id,
    epoch: deployment.epoch,
    targetId: deployment.target_id,
    contextId: deployment.context_id,
    continuity: deployment.continuity,
    build: MEDIA_EXECUTOR_BUILD,
    capability: MEDIA_CAPABILITY,
    targetRevision: deployment.revision.toString(),
  }
}
