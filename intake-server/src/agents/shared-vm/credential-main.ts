import { startCredentialProcess } from './credential-process.ts'
import { providerProxy } from './provider-proxy.ts'
import { STATUS_SOCKET } from './provider-status.ts'
import { COMMAND_SOCKET } from './credential-command.ts'
import { CATALOG_SOCKET } from './model-catalog.ts'

process.umask(0o077)
const provider = process.env.INTAKE_VM_CODEX_SUBSCRIPTION === '1' ? 'codex' : 'claude'
await startCredentialProcess(
  provider,
  {
    claudeStore: '/run/claude-store',
    codexState: '/run/codex-state',
    pairDirectory: '/run/bench-pair',
    statusSocket: STATUS_SOCKET,
    commandSocket: COMMAND_SOCKET,
    catalogSocket: CATALOG_SOCKET,
  },
  () => providerProxy('codex'),
)
