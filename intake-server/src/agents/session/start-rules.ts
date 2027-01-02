import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import type { QueuedEntry, StartRules } from './session-starts.repository.ts'
import { VM_PROFILE_ID, vmProfile } from './worker-profiles.ts'

/** Which queued sessions a worker of this configuration may start. */
export function startRules(
  config: ProcessingConfig,
  aside: readonly QueuedEntry[] = [],
): StartRules {
  return {
    scope: config,
    handlerVersion: sessionHandlerVersion,
    vmProfileId: VM_PROFILE_ID,
    servesVm: vmProfile(config.profileId),
    aside,
  }
}
