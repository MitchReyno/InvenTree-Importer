import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import type { AgentSelectionDto } from '@invimport/contracts'

/**
 * Bare mode keeps an API-key session off the keychain login, but offers only Bash, Edit and Read
 * of the built-in tools, so a guest tool session goes without it.
 */
export function claudeBareMode(selection: AgentSelectionDto, guestTools: boolean) {
  return selection.authentication === 'api_key' && !guestTools
}

/** An API-key session runs on its key, never on another sign-in the CLI found. */
export function requireClaudeKeySource(
  selection: AgentSelectionDto,
  init: Record<string, unknown>,
) {
  if (selection.authentication === 'api_key' && init.apiKeySource !== 'ANTHROPIC_API_KEY') {
    throw new NativeSessionError('agent_policy_refused')
  }
}
