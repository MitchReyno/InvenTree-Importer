import type { Server } from 'node:net'

import { CodexAccount } from './codex-login.ts'
import { credentialStore } from './claude-credential.ts'
import { claudeStatusReader, codexStatusReader, startStatusService } from './credential-status.ts'
import {
  claudeVersionRunner,
  codexCommandRunner,
  startCommandService,
  type RetireClient,
} from './credential-command.ts'
import { VersionStore } from './credential-versions.ts'
import { checkClaudeToken } from './claude-token-check.ts'
import { importLegacyClaude, importLegacyCodex } from './credential-import.ts'
import { CREDENTIAL_COMMAND_BUDGET_MS } from '@invimport/contracts'
import { join } from 'node:path'
import { codexCatalogReader, startCatalogService } from './credential-catalog.ts'
import type { StatusProvider } from './provider-status.ts'

/**
 * A token check's own deadline: inside the worker's command budget, with room for the answer to
 * travel back before the worker gives up.
 */
const TOKEN_CHECK_MS = CREDENTIAL_COMMAND_BUDGET_MS.claude - 3_000

/** Where one credential process keeps its state and serves its paired endpoints. */
export interface CredentialProcessPaths {
  claudeStore: string
  /** `claude-versions`, which only this container mounts read-write. */
  claudeVersions: string
  /** `codex-versions`, which only the Codex management container mounts read-write. */
  codexVersions: string
  /** `codex-threads/subscription`, the durable thread store the import moves threads into. */
  codexThreads: string
  codexState: string
  pairDirectory: string
  statusSocket: string
  commandSocket: string
  catalogSocket: string
}

/**
 * Starts one provider's credential process: the status, command and (for Codex) catalogue
 * endpoints, each on a Unix socket to the paired coordinator. It serves nothing to a browser.
 * Returns every server it opened, the Codex egress proxy included.
 */
export async function startCredentialProcess(
  provider: StatusProvider,
  paths: CredentialProcessPaths,
  startProxy: () => Promise<Server | undefined>,
  keeper: RetireClient,
): Promise<Server[]> {
  const servers: Server[] = []
  const signins = new VersionStore(join(paths.codexVersions, 'signin'))
  const account =
    provider === 'codex' ? new CodexAccount(signins, undefined, { keeper }) : undefined
  if (account) {
    await signins.sweepIncomplete()
    // Every start: today's signed-in home becomes a version and the default, threads moved out.
    await importLegacyCodex(paths.codexState, paths.codexThreads, signins)
  }
  // Both providers reach their provider only through their egress socket: Codex for sign-ins,
  // Claude for token checks.
  const proxy = await startProxy()
  if (proxy) {
    servers.push(proxy)
  }
  // Claude's status read opens this store read-only, so it must exist.
  if (!account) {
    credentialStore(paths.claudeStore).close()
  }

  const status = await startStatusService(
    provider,
    account ? codexStatusReader(account) : claudeStatusReader(paths.claudeStore),
    paths.pairDirectory,
    paths.statusSocket,
  )
  const tokens = new VersionStore(join(paths.claudeVersions, 'token'))
  if (!account) {
    await tokens.sweepIncomplete()
    // Every start: today's stored token becomes a version and the default, before anything reads.
    await importLegacyClaude(paths.claudeStore, tokens)
  }
  const claudeRunner = claudeVersionRunner({
    store: tokens,
    check: (token) => checkClaudeToken(token, { signal: AbortSignal.timeout(TOKEN_CHECK_MS) }),
    keeper,
  })
  const commands = await startCommandService(
    provider,
    account ? codexCommandRunner({ account, store: signins }) : claudeRunner,
    paths.pairDirectory,
    paths.commandSocket,
  )
  // Codex reads its models under the account lock this process owns; Claude's catalogue runs in a
  // container of its own (`catalog-main.ts`).
  const catalog = account
    ? await startCatalogService(
        'codex',
        codexCatalogReader(account),
        paths.pairDirectory,
        paths.catalogSocket,
      )
    : undefined

  for (const server of [status, commands, catalog]) {
    if (server) {
      servers.push(server)
    }
  }
  return servers
}
