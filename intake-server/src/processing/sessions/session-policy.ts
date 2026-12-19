/**
 * Session profiles share one handler; each has its own instruction digest and tool profile.
 * The VM tool profile `shared-vm-agent/4` has the web tool surface. It is the stage profile: it
 * seals only `/7` inputs, and only under the test-only stage input switch until switch-on.
 */
export const sessionHandlerVersion = 'processing/5'
export const sessionCommandQueue = 'bench-sessions'
export const sessionProfiles = {
  'shared-vm-agent/1': {
    instructionVersion: 'shared-vm-agent/1',
    instructionDigest: '75bd67342904a9578eaa04aceffd664d10dedf0d65743071aed95a36b644dc70',
    toolProfileVersion: 'native-session-tools/1',
  },
  'shared-vm-agent/4': {
    instructionVersion: 'shared-vm-agent/4',
    instructionDigest: '7ac3924a8155bc528509c102a5f11cf472f742713e3026e88b9892e74ed5d041',
    toolProfileVersion: 'native-session-stage-tools/1',
  },
  'native-agent/2': {
    instructionVersion: 'native-agent/2',
    instructionDigest: '75bd67342904a9578eaa04aceffd664d10dedf0d65743071aed95a36b644dc70',
    toolProfileVersion: 'native-session-tools/1',
  },
  'synthetic-session/1': {
    instructionVersion: 'synthetic-session/1',
    instructionDigest: '6ff8426a4836208006041d713846ef98e3c436cdbc6c019f69a5c8d590aec671',
    toolProfileVersion: 'native-session-tools/1',
  },
} as const
export type SessionProfileId = keyof typeof sessionProfiles

/** The VM profile whose turns run through a tool worker, with web access and protected hosts. */
export function vmToolProfile(profileId: unknown): boolean {
  return profileId === 'shared-vm-agent/4'
}

/** Every profile a paired VM deployment runs as a native agent. */
export function vmAgentProfile(profileId: unknown): boolean {
  return profileId === 'shared-vm-agent/1' || vmToolProfile(profileId)
}

/** Whether sessions under this processing profile have web access; only the VM tool profile does. */
export function webAccess(profileId: string | undefined): 'available' | 'unavailable' {
  return vmToolProfile(profileId) ? 'available' : 'unavailable'
}

export function isSessionProfile(profileId: string): profileId is SessionProfileId {
  return Object.hasOwn(sessionProfiles, profileId)
}
