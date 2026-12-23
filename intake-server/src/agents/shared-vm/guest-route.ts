import { vmAgentProfile, vmToolProfile } from '#/processing/sessions/session-policy.ts'
import { providerRoute } from './lane-binding.ts'

/** The guests a turn can run on: one provider sign-in's, with a tool worker or without. */
export interface GuestRoute {
  toolWorker: boolean
  kind: {
    provider: 'claude' | 'codex'
    authentication: 'api_key' | 'subscription'
  }
  providerRoute: ReturnType<typeof providerRoute>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The guest route a manifest needs. Throws for a manifest no guest runs. */
export function guestRoute(manifest: { profile_id?: unknown; agent?: unknown }): GuestRoute {
  const agent = isRecord(manifest.agent) ? manifest.agent : undefined
  if (
    !vmAgentProfile(manifest.profile_id) ||
    (agent?.provider !== 'claude' && agent?.provider !== 'codex') ||
    (agent.authentication !== 'api_key' && agent.authentication !== 'subscription')
  ) {
    throw new Error('runner_profile_refused')
  }
  const kind = { provider: agent.provider, authentication: agent.authentication } as const
  return {
    toolWorker: vmToolProfile(manifest.profile_id),
    kind,
    providerRoute: providerRoute(kind.provider, kind.authentication),
  }
}

/** The name that offers, admissions and waiters of one route share. */
export function routeKey(route: { providerRoute: string | undefined; toolWorker: boolean }) {
  return `${route.providerRoute}:${route.toolWorker ? 'tools' : 'plain'}`
}

/** An earlier turn's recorded command, when a guest could still answer for it. */
export function reapCommand(text: string) {
  try {
    const command: unknown = JSON.parse(text)
    if (!isRecord(command) || !isRecord(command.manifest)) {
      return undefined
    }
    guestRoute(command.manifest)
    return { ...command, manifest: command.manifest }
  } catch {
    return undefined
  }
}
