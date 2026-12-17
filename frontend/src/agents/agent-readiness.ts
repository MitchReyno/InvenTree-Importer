import type { QueryClient } from '@tanstack/react-query'
import type { AgentProviderId, AgentReadinessDto, ReadinessReason } from '@invimport/contracts'
import { serverQueryKey, type ServerScope } from '#/queries/scope'

/** How often the app shell reads readiness while a page is open. */
export const AGENT_READINESS_REFRESH_MS = 60_000

const PROVIDER_NAME: Record<AgentProviderId, string> = { claude: 'Claude', codex: 'Codex' }

export function agentReadinessKey(scope: ServerScope) {
  return serverQueryKey(scope, 'agent-readiness')
}

/** Where the strip's link goes: the Providers subsection of Settings › Agents. */
export const READINESS_FIX_HASH = '#settings/agents/providers'

/**
 * Reads readiness after a change to what it depends on. A read already out may have looked before
 * the change, so it is dropped first and its answer is never shown.
 */
export async function readReadinessAgain(queryClient: QueryClient, scope: ServerScope) {
  const queryKey = agentReadinessKey(scope)
  await queryClient.cancelQueries({ queryKey })
  await queryClient.invalidateQueries({ queryKey })
}

/** One warning of the readiness strip: what is wrong, then why and what it stops. */
export type ReadinessLine = { headline: string; detail: string }

/** Why a named provider can't run, as a clause. */
// TODO(#1031): says “credential”, since a reason names no sign-in method.
function cannotRun(provider: AgentProviderId, reason: ReadinessReason) {
  const name = PROVIDER_NAME[provider]
  switch (reason) {
    case 'off':
      return `${name} is off`
    case 'missing':
      return `${name} has no credential saved`
    case 'signed_out':
      return `${name} is signed out`
    case 'refused':
      return `${name}’s credential was refused`
    case 'turn_refused':
      return `${name}’s last session couldn’t sign in`
  }
}

/** Why the provider just named can't run, as a sentence. */
function itCannotRun(reason: ReadinessReason) {
  switch (reason) {
    case 'off':
      return 'It is off.'
    case 'missing':
      return 'It has no credential saved.'
    case 'signed_out':
      return 'It is signed out.'
    case 'refused':
      return 'Its credential was refused.'
    case 'turn_refused':
      return 'Its last session couldn’t sign in.'
  }
}

/** The strip's warning for a readiness answer; none when agents can run. */
export function readinessLine(readiness: AgentReadinessDto): ReadinessLine | null {
  switch (readiness.state) {
    case 'ready':
      return null
    case 'no_provider_can_run': {
      const claude = cannotRun('claude', readiness.reasons.claude)
      const codex = cannotRun('codex', readiness.reasons.codex)
      return {
        headline: 'No provider can run agents.',
        detail: `New agent sessions won’t start: ${claude}, and ${codex}.`,
      }
    }
    case 'default_cannot_run':
      return {
        headline: `${PROVIDER_NAME[readiness.provider]}, the default provider, can’t run agents.`,
        detail: `${itCannotRun(readiness.reason)} Steps set to Default will fail.`,
      }
  }
}
