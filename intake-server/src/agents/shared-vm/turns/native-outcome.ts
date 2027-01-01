import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { turnEndOf, type TurnEnd } from './turn-end.ts'

export interface NativeTurnSteps {
  /** Writes this turn's egress policy; the provider must not start until it succeeds. */
  publishPolicy?: () => Promise<void>
  /** Starts and runs the provider turn. */
  run: () => Promise<void>
}

/**
 * Runs a native provider turn and maps its failure to a turn end. A policy that can't be
 * published is a recorded failure before the provider starts, so the slot is released through
 * the normal outcome instead of looking like an unconfirmed worker.
 */
export async function nativeTurnOutcome(steps: NativeTurnSteps): Promise<TurnEnd> {
  try {
    await steps.publishPolicy?.()
    await steps.run()
  } catch (error) {
    if (error instanceof ResearchReapPendingError) {
      throw error
    }
    return turnEndOf(error)
  }
  return { outcome: 'done' }
}
