import { COMMAND_PROTOCOL } from './credentials/credential-command.ts'
import { CATALOG_PROTOCOL } from './model-catalog.ts'
import { STATUS_PROTOCOL } from './provider-status.ts'

/** The paired services whose support is decided by their own connection's greeting. */
export type GuestService = 'status' | 'catalog' | 'command'

/** The protocol each service's current guest greets with: `<family>/<version>`. */
const CURRENT_PROTOCOLS: ReadonlyArray<readonly [GuestService, string]> = [
  ['status', STATUS_PROTOCOL],
  ['catalog', CATALOG_PROTOCOL],
  ['command', COMMAND_PROTOCOL],
]

const VERSION_PATTERN = /^[1-9][0-9]*$/

/**
 * The service whose guest is outdated when a connection greets with an earlier version of that
 * service's protocol. A newer, malformed or unrelated greeting names none.
 */
export function outdatedGuestService(ready: unknown): GuestService | undefined {
  if (typeof ready !== 'string') {
    return undefined
  }
  for (const [service, current] of CURRENT_PROTOCOLS) {
    if (isEarlierVersion(ready, current)) {
      return service
    }
  }
  return undefined
}

/** Whether a greeting names an earlier version of the current protocol's family. */
export function isEarlierVersion(greeted: string, current: string): boolean {
  const prefix = `${protocolFamily(current)}/`
  if (!greeted.startsWith(prefix)) {
    return false
  }
  const version = greeted.slice(prefix.length)
  if (!VERSION_PATTERN.test(version)) {
    return false
  }
  return Number(version) < protocolVersion(current)
}

function protocolFamily(protocol: string): string {
  return protocol.slice(0, protocol.lastIndexOf('/'))
}

function protocolVersion(protocol: string): number {
  return Number(protocol.slice(protocol.lastIndexOf('/') + 1))
}
