import type { PoolClient } from 'pg'
import { selectDeploymentWithTarget } from '#/execution/deployments.repository.ts'
import { capabilityHeldBy } from './effects-capability.ts'
import { effectsBuildFor, type EffectsBuild, type EffectsCapability } from './effects-plan.ts'

export interface EffectsDeployment {
  deploymentId: string
  epoch: string
  targetId: string
  contextId: string
  continuity: string
  targetRevision: string
  build: EffectsBuild
  capability: EffectsCapability
}

/** The configured deployment and its target's revision; a successful lookup grants no apply authority. */
export async function effectsDeployment(
  client: PoolClient,
  input: { deploymentId: string; targetId: string; contextId: string; origin: string },
): Promise<EffectsDeployment | null> {
  const result = await selectDeploymentWithTarget(client, input)
  const row = result[0]
  if (
    !row ||
    row.origin !== input.origin ||
    row.current_context_id !== input.contextId ||
    !capabilityHeldBy(row.capability, row.profile) ||
    effectsBuildFor(row.capability) !== row.build
  ) {
    return null
  }
  return {
    deploymentId: row.id,
    epoch: row.epoch,
    targetId: row.target_id,
    contextId: row.context_id,
    continuity: row.continuity,
    build: row.build as EffectsBuild,
    capability: row.capability as EffectsCapability,
    targetRevision: row.revision.toString(),
  }
}
