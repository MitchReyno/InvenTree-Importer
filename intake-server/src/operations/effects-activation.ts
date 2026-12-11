import type { Pool } from 'pg'

/**
 * Whether this build may activate a target's `/3` effects deployment. Shipped false: no target
 * crosses the `bench-effects-plan/3` boundary before the switch-on build flips it.
 */
export const EFFECTS_ACTIVATION_ENABLED = false

export interface EffectsActivationInput {
  /** The earlier runner's own retained configuration. */
  runnerConfigPath: string
  /** Where the `/3` writer's configuration is written. */
  stageRunnerConfigPath: string
  /** Where the earlier runner's verify-only configuration is written. */
  verifyRunnerConfigPath: string
  actorId: string
  /** The `/3` deployment's origin; by default the canonical spelling of the earlier listener. */
  origin?: string
  /** The earlier origin retyped, needed when it spells the listener another way. */
  confirmInventory?: string
}

export interface EffectsActivation {
  outcome: 'activated' | 'already_active'
  deploymentId: string
  cutoverId: string
  retiredRunIds: string[]
}

export async function activateEffectsDeployment(
  _pool: Pool,
  _input: EffectsActivationInput,
  _options: { enabled: boolean },
): Promise<EffectsActivation> {
  throw new Error('not_implemented')
}
