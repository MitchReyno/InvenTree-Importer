/**
 * Session profiles share one handler; each has its own instruction digest and tool profile.
 * Only the VM profile `shared-vm-agent/4` has the web tool surface.
 */
export const sessionHandlerVersion = 'processing/5'
export const sessionCommandQueue = 'bench-sessions'
export const sessionProfiles = {
  'shared-vm-agent/4': {
    instructionVersion: 'shared-vm-agent/4',
    instructionDigest: '7ac3924a8155bc528509c102a5f11cf472f742713e3026e88b9892e74ed5d041',
  },
  'native-agent/3': {
    instructionVersion: 'native-agent/3',
    instructionDigest: '1b5a2bb24655f30788aa60aa70677cabd002a5259224c53b304f5fcc11013bc5',
  },
  'synthetic-session/1': {
    instructionVersion: 'synthetic-session/1',
    instructionDigest: '6ff8426a4836208006041d713846ef98e3c436cdbc6c019f69a5c8d590aec671',
  },
} as const
export type SessionProfileId = keyof typeof sessionProfiles

/** The profile a paired VM runs, through a tool worker, with web access and protected hosts. */
export function vmAgentProfile(profileId: unknown): boolean {
  return profileId === 'shared-vm-agent/4'
}

/**
 * The profile whose provider sessions run directly on the worker's host, which has no web access
 * and no guest.
 */
export function hostAgentProfile(profileId: unknown): boolean {
  return profileId === 'native-agent/3'
}

/** Whether sessions under this processing profile have web access; only the VM profile does. */
export function webAccess(profileId: string | undefined): 'available' | 'unavailable' {
  return vmAgentProfile(profileId) ? 'available' : 'unavailable'
}

/** Whether this names a session profile: one a process can start on and a stored session runs. */
export function isSessionProfile(profileId: string): profileId is SessionProfileId {
  return Object.hasOwn(sessionProfiles, profileId)
}
