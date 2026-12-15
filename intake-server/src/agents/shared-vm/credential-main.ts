import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { startCredentialProcess } from './credentials/credential-process.ts'
import { providerProxy, startManagementProxy } from './provider-proxy.ts'
import { STATUS_SOCKET } from './provider-status.ts'
import { COMMAND_SOCKET } from './credentials/credential-command.ts'
import { CATALOG_SOCKET } from './model-catalog.ts'
import { keeperRetireClient } from './keeper-retire.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'

async function main(log: EventLog) {
  rawOutputEvents.attach(log)
  process.umask(0o077)
  const provider = process.env.INTAKE_VM_CODEX_SUBSCRIPTION === '1' ? 'codex' : 'claude'
  // Node fetch for key checks and lists has its own API-only socket. Account CLI
  // processes keep the subscription proxy at 14316.
  if (provider === 'codex') {
    await startManagementProxy(process.env)
  }
  await startCredentialProcess(
    provider,
    {
      claudeStore: '/run/claude-store',
      claudeVersions: '/run/claude-versions',
      codexState: '/run/codex-state',
      codexVersions: '/run/codex-versions',
      codexThreads: '/run/codex-threads',
      pairDirectory: '/run/bench-pair',
      statusSocket: STATUS_SOCKET,
      commandSocket: COMMAND_SOCKET,
      catalogSocket: CATALOG_SOCKET,
      readyFile: '/tmp/bench-status/ready',
    },
    () => providerProxy(provider),
    keeperRetireClient(),
    undefined,
    log,
  )
}

runEntrypoint('vm-credentials', main, undefined, undefined, systemClock)
