import type { StartFreshEligibilityDto } from '@invimport/contracts'
import type { FreshReason } from '#/queries/useFreshRead'
import { startFreshReason } from './start-fresh'

/** A read behind a decision: whether its non-status fields are current, and whether it failed. */
export interface SourceState {
  current: boolean
  failed: boolean
}

/** The agent settings a page holds, to compare with the revision a decision used. */
export interface SettingsState extends SourceState {
  revision: string | undefined
}

function waiting({ current, failed }: SourceState): FreshReason | undefined {
  if (failed) {
    return 'Status unavailable'
  }
  return current ? undefined : 'Updating…'
}

/** Whether a decision used other settings than the page holds, or ones it can't compare yet. */
export function settingsDiffer(
  eligibility: StartFreshEligibilityDto | undefined,
  settings: Pick<SettingsState, 'revision'>,
) {
  const used = eligibility?.settings_revision
  return used !== undefined && used !== null && used !== settings.revision
}

/**
 * Why Start fresh can't be offered from this decision now, or undefined when it can. Every Start
 * fresh asks this: the decision counts only while the read that gave it is current and, if it used
 * the agent settings, while the page's current settings are the same ones.
 */
export function freshEligibility(
  eligibility: StartFreshEligibilityDto | undefined,
  source: SourceState,
  settings: SettingsState | undefined,
): string | undefined {
  const sourceWaits = waiting(source)
  if (sourceWaits) {
    return sourceWaits
  }
  const usedSettings = typeof eligibility?.settings_revision === 'string'
  if (usedSettings && settings) {
    const settingsWait = waiting(settings)
    if (settingsWait) {
      return settingsWait
    }
    if (settingsDiffer(eligibility, settings)) {
      return 'Updating…'
    }
  }

  return startFreshReason(eligibility)
}
