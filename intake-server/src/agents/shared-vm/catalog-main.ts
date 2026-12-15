// Claude's model catalogue service. It runs in a container of its own with no network, so its
// models-endpoint reads reach only the Anthropic-only egress socket, never the management
// container's network. It mounts the token versions read-only.
import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { catalogByMethod, keyCatalogReader } from './credentials/api-key.ts'
import { providerProxy } from './provider-proxy.ts'
import { claudeCatalogReader, startCatalogService } from './credentials/credential-catalog.ts'
import { VersionStore } from './credentials/credential-versions.ts'
import { CATALOG_SOCKET } from './model-catalog.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'

async function main(log: EventLog) {
  process.umask(0o077)
  await providerProxy('claude')
  await startCatalogService(
    'claude',
    catalogByMethod(
      claudeCatalogReader(new VersionStore('/run/claude-versions/token')),
      keyCatalogReader('claude', new VersionStore('/run/claude-versions/key')),
    ),
    '/run/bench-pair',
    CATALOG_SOCKET,
    log,
  )
}

runEntrypoint('vm-catalog', main, undefined, undefined, systemClock)
