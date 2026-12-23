import type { SessionInputDto } from '@invimport/contracts'

/**
 * Session profiles share one handler; each has its own instruction digest and tool profile.
 * The VM tool profile `shared-vm-agent/4` has the web tool surface. It and the host profile
 * `native-agent/3` are the stage profiles: they seal only `/7` inputs (`configuredInputVersion`).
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
  'native-agent/3': {
    instructionVersion: 'native-agent/3',
    instructionDigest: '1b5a2bb24655f30788aa60aa70677cabd002a5259224c53b304f5fcc11013bc5',
    toolProfileVersion: 'native-session-stage-tools/1',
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

/** Every profile whose provider sessions run directly on the worker's host. */
export function hostAgentProfile(profileId: unknown): boolean {
  return profileId === 'native-agent/2' || profileId === 'native-agent/3'
}

/** Whether this is the input of a host stage session, which has no web access and no guest. */
export function hostStageInput(
  manifest: Pick<SessionInputDto, 'profile_id' | 'schema_version'>,
): boolean {
  return hostAgentProfile(manifest.profile_id) && manifest.schema_version === 'bench-intake-input/7'
}

/** Whether sessions under this processing profile have web access; only the VM tool profile does. */
export function webAccess(profileId: string | undefined): 'available' | 'unavailable' {
  return vmToolProfile(profileId) ? 'available' : 'unavailable'
}

const selectableProfiles: readonly string[] = [
  'synthetic-session/1',
  'native-agent/3',
  'shared-vm-agent/4',
] satisfies SessionProfileId[]

/** Whether a web process or worker can start on this profile; each one seals only `/7` inputs. */
export function selectableProfile(profileId: string): profileId is SessionProfileId {
  return selectableProfiles.includes(profileId)
}

/** Every profile a stored session may name, the ones no process can start on included. */
export function isSessionProfile(profileId: string): profileId is SessionProfileId {
  return Object.hasOwn(sessionProfiles, profileId)
}
