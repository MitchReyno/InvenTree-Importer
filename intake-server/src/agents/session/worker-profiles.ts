/** The one profile that runs in the paired VM. */
export const VM_PROFILE_ID = 'shared-vm-agent/4'

export function vmProfile(profileId: string | undefined) {
  return profileId === VM_PROFILE_ID
}

/**
 * Whether a worker serving `worker` claims an attempt sealed for `sealed`: a VM worker only its
 * own profile, and a host worker no VM profile.
 */
export function workerRuns(worker: string | undefined, sealed: string) {
  return vmProfile(worker) ? sealed === worker : !vmProfile(sealed)
}
