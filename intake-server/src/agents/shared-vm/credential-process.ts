import type { Server } from 'node:net'

import { CodexAccount } from './codex-login.ts'
import { credentialStore } from './claude-credential.ts'
import { claudeStatusReader, codexStatusReader, startStatusService } from './credential-status.ts'
import {
  claudeCommandRunner,
  codexCommandRunner,
  startCommandService,
} from './credential-command.ts'
import { codexCatalogReader, startCatalogService } from './credential-catalog.ts'
import type { StatusProvider } from './provider-status.ts'

/** Where one credential process keeps its state and serves its paired endpoints. */
export interface CredentialProcessPaths {
  claudeStore: string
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
): Promise<Server[]> {
  const servers: Server[] = []
  const account = provider === 'codex' ? new CodexAccount(paths.codexState) : undefined
  if (account) {
    const proxy = await startProxy()
    if (proxy) {
      servers.push(proxy)
    }
  }
  // The status read opens the Claude store read-only, so it must exist first.
  const claudeStore = account ? undefined : credentialStore(paths.claudeStore)

  const status = await startStatusService(
    provider,
    account ? codexStatusReader(account) : claudeStatusReader(paths.claudeStore),
    paths.pairDirectory,
    paths.statusSocket,
  )
  const commands = await startCommandService(
    provider,
    account ? codexCommandRunner(account) : claudeCommandRunner(claudeStore!),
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
