import { readFileSync } from 'node:fs'
import { managementServer } from './credential-http.ts'

import { CodexAccount } from './codex-login.ts'
import { credentialStore } from './claude-credential.ts'
import { providerProxy } from './provider-proxy.ts'
import { claudeStatusReader, codexStatusReader, startStatusService } from './credential-status.ts'
import { STATUS_SOCKET } from './provider-status.ts'
import {
  claudeCommandRunner,
  codexCommandRunner,
  COMMAND_SOCKET,
  startCommandService,
} from './credential-command.ts'
import { codexCatalogReader, startCatalogService } from './credential-catalog.ts'
import { CATALOG_SOCKET } from './model-catalog.ts'

process.umask(0o077)
const key = readFileSync('/run/operator/key', 'utf8').trim()
const codex = process.env.INTAKE_VM_CODEX_SUBSCRIPTION === '1'
const account = codex ? new CodexAccount('/run/codex-state') : undefined
if (codex) {
  await providerProxy('codex')
}
// Creates the Claude store before the status read opens it read-only.
const claudeStore = codex ? undefined : credentialStore('/run/claude-store')
managementServer(
  '/run/claude-store',
  process.env.INTAKE_OPERATOR_ORIGIN ?? '',
  key,
  account,
).listen(codex ? 14317 : 14315, '0.0.0.0')
await startStatusService(
  codex ? 'codex' : 'claude',
  account ? codexStatusReader(account) : claudeStatusReader('/run/claude-store'),
  '/run/bench-pair',
  STATUS_SOCKET,
)
// Credential changes from the paired worker, on a socket of their own.
await startCommandService(
  codex ? 'codex' : 'claude',
  account ? codexCommandRunner(account) : claudeCommandRunner(claudeStore!),
  '/run/bench-pair',
  COMMAND_SOCKET,
)
// Codex reads its models under the account lock this process owns; Claude's catalogue runs in a
// container of its own (`catalog-main.ts`).
if (account) {
  await startCatalogService('codex', codexCatalogReader(account), '/run/bench-pair', CATALOG_SOCKET)
}
