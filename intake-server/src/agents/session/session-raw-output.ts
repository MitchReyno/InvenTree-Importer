import { homedir } from 'node:os'
import type { AgentSelectionDto } from '@invimport/contracts'
import type { NativeAgentHost } from '#/agents/environment.ts'
import {
  RawOutputRecorder,
  type RawOutputCutoff,
  type RawOutputRoute,
} from '#/agents/raw-output/raw-output.ts'
import { environmentSecrets } from '#/agents/raw-output/redaction.ts'
import { claudeTokenReader } from '#/agents/shared-vm/credentials/claude-token-reader.ts'

/**
 * Where a turn's raw output may keep text. Only routes whose credentials the recorder can know
 * keep it: an API key from the environment, and the Claude VM subscription token with its store
 * read again at the end. Every other route, the Codex and host subscriptions included, keeps
 * totals only.
 */
export function rawOutputRoute(
  host: NativeAgentHost,
  selection: AgentSelectionDto,
): RawOutputRoute {
  if (selection.authentication === 'api_key') {
    return { kind: 'text' }
  }
  const claudeVmSubscription =
    selection.provider === 'claude' &&
    host.guestClaudeToken !== undefined &&
    host.claudeTokenDirectory !== undefined
  if (claudeVmSubscription) {
    return {
      kind: 'claude_vm_subscription',
      readStore: claudeTokenReader(host.claudeTokenDirectory!),
    }
  }
  return { kind: 'withheld' }
}

/**
 * The recorder for one session turn. `env` is the CLI's own environment, the capability variable
 * included, so every secret-named value the CLI can see is known.
 */
export function sessionRawOutputRecorder(
  host: NativeAgentHost,
  selection: AgentSelectionDto,
  env: NodeJS.ProcessEnv,
  capability: { variable: string; value: string },
  /** The turn's capture cutoff, on the local `clock.now()` monotonic clock. */
  cutoff?: RawOutputCutoff,
) {
  return new RawOutputRecorder({
    cutoff,
    provider: selection.provider,
    route: rawOutputRoute(host, selection),
    secrets: [{ value: capability.value, label: capability.variable }, ...environmentSecrets(env)],
    // The CLI's home, and the runtime's in case the CLI's is unset or prints the real one.
    homes: [env.HOME, homedir()].filter((home): home is string => Boolean(home)),
  })
}
