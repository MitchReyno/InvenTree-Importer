import { Client } from 'pg'

/**
 * A PostgreSQL URL for a loopback server, checked both as written and as the `pg` driver reads it.
 */
export function localDatabaseUrl(value: string | undefined) {
  if (!value) {
    throw new Error('agent_database_required')
  }
  // A NUL in any field, encoded or not, would reach the PostgreSQL startup packet.
  if (value.includes('\0') || /%00/i.test(value)) {
    throw new Error('local_agent_database_required')
  }
  let host = ''
  let port = 0
  try {
    const url = new URL(value)
    // The URL's own authority must be loopback, and `pg` must not be told to go elsewhere.
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.searchParams.has('host') ||
      url.searchParams.has('hostaddr')
    ) {
      throw new Error('local_agent_database_required')
    }
    ;({ host, port } = new Client({ connectionString: value }))
  } catch {
    throw new Error('local_agent_database_required')
  }
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('local_agent_database_required')
  }
  return value
}
