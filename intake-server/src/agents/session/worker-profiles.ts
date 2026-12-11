import { inArray, notInArray, type AnyColumn, type SQL } from 'drizzle-orm'

const VM_PROFILES = ['shared-vm-agent/1', 'shared-vm-agent/3', 'shared-vm-agent/4']

/** No worker runs it any more, so whichever worker finds one of its attempts settles it. */
export const RETIRED_PROFILE = 'shared-vm-agent/2'

export function vmProfile(profileId: string | undefined) {
  return profileId !== undefined && VM_PROFILES.includes(profileId)
}

/**
 * Whether a worker serving `worker` claims an attempt sealed for `sealed`: a VM worker only its
 * own profile, a host worker no VM profile, and either a retired one, to settle it.
 */
export function workerRuns(worker: string | undefined, sealed: string) {
  if (sealed === RETIRED_PROFILE) {
    return true
  }
  return vmProfile(worker) ? sealed === worker : !vmProfile(sealed)
}

/** `workerRuns` over an attempt's sealed profile column, for the scans that order claims. */
export function workerRunsColumn(worker: string | undefined, sealed: AnyColumn): SQL {
  if (worker !== undefined && vmProfile(worker)) {
    return inArray(sealed, [worker, RETIRED_PROFILE])
  }
  return notInArray(sealed, VM_PROFILES)
}
