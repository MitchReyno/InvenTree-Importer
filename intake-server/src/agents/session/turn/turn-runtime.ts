import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { agentEnvironment, privateDirectory, type NativeAgentHost } from '#/agents/environment.ts'
import type { SessionDriver } from '#/agents/session/session-runner.service.ts'
import { runClaudeSession, runCodexSession } from '#/agents/session/session-adapters.ts'

export function nativeDriver(
  host: NativeAgentHost,
  selection: NonNullable<ProcessingInputV7Dto['agent']>,
): SessionDriver {
  return async (ungated, context) => {
    // The runner's last check: only it has the Match state and opening brief the check reads.
    const turn = { ...ungated, sendGate: context.sendGate }
    const env = agentEnvironment(host, selection, context.cwd)
    if (selection.provider === 'codex') {
      await privateDirectory(env.CODEX_HOME!)
      return runCodexSession(
        host,
        selection,
        turn,
        context.cwd,
        env,
        context.signal,
        context.rawOutput,
      )
    }
    return runClaudeSession(
      host,
      selection,
      turn,
      context.cwd,
      env,
      context.signal,
      context.rawOutput,
    )
  }
}
