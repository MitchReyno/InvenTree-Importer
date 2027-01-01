import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { STOCK_PLAN } from './fake-executor.ts'

/** The runner's profile of the owned server at `origin`. */
export const ownedProfile = (
  origin: string,
  plan: Pick<EffectsPlan, 'targetId' | 'contextId' | 'capability'> = STOCK_PLAN,
): TargetProfile => ({
  kind: 'owned-disposable',
  targetId: plan.targetId,
  contextId: plan.contextId,
  origin,
  protectedOrigins: ['https://protected.invalid'],
  credential: 'owned-fake-token',
  effectsCapability: plan.capability,
})
