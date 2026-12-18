import type { SessionInputDto } from '@invimport/contracts'
import { agentEnvironment, privateDirectory, type NativeAgentHost } from '#/agents/environment.ts'
import type { SessionDriver } from '#/agents/session/session-runner.service.ts'
import { runClaudeSession, runCodexSession } from '#/agents/session/session-adapters.ts'

export function nativeDriver(
  host: NativeAgentHost,
  selection: NonNullable<SessionInputDto['agent']>,
): SessionDriver {
  return async (turn, context) => {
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
