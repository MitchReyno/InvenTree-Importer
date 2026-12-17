import { timeoutSignal } from '#/time/clock.ts'
import { keyRunner, keyCatalogReader, catalogByMethod, sweepIncompleteKeys } from './api-key.ts'
import { isKeyCommand } from './credential-command.ts'
import type { Server } from 'node:net'

import { CodexAccount } from './codex-login.ts'
import { claudeStatusReader, codexStatusReader, startStatusService } from './credential-status.ts'
import {
  claudeVersionRunner,
  codexCommandRunner,
  startCommandService,
  type RetireClient,
} from './credential-command.ts'
import { VersionStore } from './credential-versions.ts'
import { checkClaudeToken } from './claude-token-check.ts'
import type { KeeperRetry } from './credential-intent.ts'
import { prepareClaude, prepareCodex } from './credential-start.ts'
import { CREDENTIAL_COMMAND_BUDGET_MS } from '@invimport/contracts'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { codexCatalogReader, startCatalogService } from './credential-catalog.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'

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
  /**
   * Written once every endpoint listens, holding this process's start time, so provisioning can
   * tell the current process is ready.
   */
  readyFile: string
}

async function writeReady(path: string, startedAt: () => Date) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const incoming = `${path}.tmp`
  await writeFile(incoming, startedAt().toISOString(), { mode: 0o600 })
  await rename(incoming, path)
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
  /** When this process started; the ready marker records it. */
  startedAt: () => Date,
  retry?: KeeperRetry,
): Promise<Server[]> {
  const servers: Server[] = []
  // An earlier process's file never says this one is ready.
  await rm(paths.readyFile, { force: true })
  const signins = new VersionStore(join(paths.codexVersions, 'signin'))
  const account =
    provider === 'codex' ? new CodexAccount(signins, undefined, { keeper }) : undefined
  // Both providers reach their provider only through their egress socket: Codex for sign-ins and
  // a recorded sign-out's logout, Claude for token checks.
  const proxy = await startProxy()
  if (proxy) {
    servers.push(proxy)
  }
  const tokens = new VersionStore(join(paths.claudeVersions, 'token'))
  // A start that can't finish a recorded change throws here, so it never reports ready.
  if (account) {
    await prepareCodex(paths, signins, { account, keeper, retry })
  } else {
    await prepareClaude(paths, tokens, { keeper, retry })
  }

  const status = await startStatusService(
    provider,
    account ? codexStatusReader(account, signins) : claudeStatusReader(tokens),
    paths.pairDirectory,
    paths.statusSocket,
  )
  const claudeRunner = claudeVersionRunner({
    store: tokens,
    check: async (token) => {
      const timeout = timeoutSignal(TOKEN_CHECK_MS)
      try {
        return await checkClaudeToken(token, { signal: timeout.signal })
      } finally {
        timeout.cancel()
      }
    },
    keeper,
  })
  const keys = new VersionStore(join(account ? paths.codexVersions : paths.claudeVersions, 'key'))
  await sweepIncompleteKeys(keys, keeper)
  const keyCommands = keyRunner(provider, keys, keeper)
  const subscription = account ? codexCommandRunner({ account, store: signins }) : claudeRunner
  const commands = await startCommandService(
    provider,
    (command) => (isKeyCommand(command) ? keyCommands(command) : subscription(command)),
    paths.pairDirectory,
    paths.commandSocket,
  )
  // Codex reads its models under the account lock this process owns; Claude's catalogue runs in a
  // container of its own (`catalog-main.ts`).
  const catalog = account
    ? await startCatalogService(
        'codex',
        catalogByMethod(codexCatalogReader(account), keyCatalogReader('codex', keys)),
        paths.pairDirectory,
        paths.catalogSocket,
      )
    : undefined

  for (const server of [status, commands, catalog]) {
    if (server) {
      servers.push(server)
    }
  }
  // TODO(#834): an endpoint that failed to start leaves the process running without it.
  const listening = status !== undefined && commands !== undefined
  if (listening && (!account || catalog !== undefined)) {
    await writeReady(paths.readyFile, startedAt)
  }
  return servers
}
