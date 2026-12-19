const VM_PROFILES = ['shared-vm-agent/1', 'shared-vm-agent/4']

export function vmProfile(profileId: string | undefined) {
  return profileId !== undefined && VM_PROFILES.includes(profileId)
}

/**
 * Whether a worker serving `worker` claims an attempt sealed for `sealed`: a VM worker only its
 * own profile, and a host worker no VM profile.
 */
export function workerRuns(worker: string | undefined, sealed: string) {
  return vmProfile(worker) ? sealed === worker : !vmProfile(sealed)
}
