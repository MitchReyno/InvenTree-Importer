import { NativeSessionError } from './failures/failure-model.ts'
import { isAbsolute, join, resolve } from 'node:path'
import { lstat, mkdir } from 'node:fs/promises'
import type { AgentSelectionDto } from '@invimport/contracts'

export interface NativeAgentHost {
  codexExecutable: string
  claudeExecutable: string
  stateRoot: string
  env: NodeJS.ProcessEnv
  /** A VM child can only receive a key from the version mounted by its keeper. */
  guest?: boolean
  guestRoot?: string
  guestProxyPort?: number
  guestKey?: { provider: 'claude' | 'codex'; key: string }
  guestTools?: boolean
  guestCodexSubscription?: boolean
  guestClaudeToken?: string
  /** The guest's Claude credential store, read again when a turn's raw output is finalized. */
  claudeTokenDirectory?: string
  /** A guest tool worker's container out-of-memory kill count; a host session has none. */
  containerOomKills?: () => number | undefined
}

/** Explicit host config only. No dotenv discovery, auth-store copying, or inventory credential inheritance. */
export function nativeAgentHost(env: NodeJS.ProcessEnv): NativeAgentHost {
  const stateRoot = env.INTAKE_AGENT_STATE_ROOT
  if (!stateRoot || !isAbsolute(stateRoot)) {
    throw new Error('private_agent_state_required')
  }
  return {
    stateRoot: resolve(stateRoot),
    codexExecutable: env.INTAKE_CODEX_EXECUTABLE ?? 'codex',
    claudeExecutable: env.INTAKE_CLAUDE_EXECUTABLE ?? 'claude',
    env,
  }
}

export async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077
  ) {
    throw new Error('private_agent_state_required')
  }
  return path
}

export function agentEnvironment(
  host: NativeAgentHost,
  selection: AgentSelectionDto,
  cwd: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TMPDIR: cwd }
  for (const name of ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SHELL', 'SYSTEMROOT']) {
    if (host.env[name] !== undefined) {
      env[name] = host.env[name]
    }
  }
  // Ambient provider credentials and outbound proxies never select the billing route.
  if (selection.provider === 'codex') {
    env.CODEX_HOME = join(
      host.stateRoot,
      selection.authentication === 'subscription' ? 'codex' : 'codex-api',
    )
  }
  if (
    selection.provider === 'claude' &&
    selection.authentication === 'subscription' &&
    host.guestClaudeToken
  ) {
    env.CLAUDE_CODE_OAUTH_TOKEN = host.guestClaudeToken
    env.HTTPS_PROXY = 'http://127.0.0.1:14316'
    env.NO_PROXY = 'localhost,127.0.0.1,::1'
  }
  if (
    host.guestCodexSubscription &&
    selection.provider === 'codex' &&
    selection.authentication === 'subscription'
  ) {
    // One fixed home for every sign-in version, since Codex's state database stores absolute
    // rollout paths; the databases live in the durable thread store (design decision 7).
    env.CODEX_HOME = '/run/codex-state/account'
    env.CODEX_SQLITE_HOME = '/run/codex-threads/sqlite'
    env.HTTPS_PROXY = 'http://127.0.0.1:14316'
    env.NO_PROXY = '127.0.0.1,localhost'
  }
  if (selection.authentication === 'api_key') {
    const keyName = selection.provider === 'codex' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'
    const key = host.guest
      ? host.guestKey?.provider === selection.provider
        ? host.guestKey.key
        : undefined
      : host.env[keyName]
    if (host.guest) {
      env.HTTPS_PROXY = 'http://127.0.0.1:' + (host.guestProxyPort ?? 14316)
      env.NO_PROXY = 'localhost,127.0.0.1,::1'
      if (selection.provider === 'codex') {
        env.CODEX_HOME = join(host.guestRoot ?? '/', 'run/codex-api')
      }
    }
    if (!key?.trim()) {
      throw new NativeSessionError('agent_login_required')
    }
    env[keyName] = key
  }
  return env
}
