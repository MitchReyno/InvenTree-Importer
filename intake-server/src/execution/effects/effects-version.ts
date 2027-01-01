export const FOURTH_EFFECTS_VERSION = 'bench-effects-plan/4'
export const FIFTH_EFFECTS_VERSION = 'bench-effects-plan/5'

/**
 * The plan versions, each of which a real InvenTree can run: stock attributed by scan, create,
 * link and read-back, and replies decoded as InvenTree sends them.
 */
export type EffectsVersion = typeof FOURTH_EFFECTS_VERSION | typeof FIFTH_EFFECTS_VERSION
