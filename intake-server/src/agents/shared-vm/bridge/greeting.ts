import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'

/** A service greeting's provider: exactly `ready` and a known provider, or refused. */
export function serviceProvider(greeting: Record<string, unknown>): StatusProvider {
  const provider = greeting.provider
  if ((provider !== 'claude' && provider !== 'codex') || Object.keys(greeting).length !== 2) {
    throw new Error('runner_protocol_mismatch')
  }
  return provider
}
