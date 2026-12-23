export const FOURTH_EFFECTS_VERSION = 'bench-effects-plan/4'
export const FIFTH_EFFECTS_VERSION = 'bench-effects-plan/5'

/**
 * The plan versions a real InvenTree can run: stock attributed by scan, create, link and
 * read-back, and replies decoded as InvenTree 1.5.0 sends them.
 */
export type RealServerVersion = typeof FOURTH_EFFECTS_VERSION | typeof FIFTH_EFFECTS_VERSION

export function isRealServerVersion(version: string): version is RealServerVersion {
  return version === FOURTH_EFFECTS_VERSION || version === FIFTH_EFFECTS_VERSION
}
