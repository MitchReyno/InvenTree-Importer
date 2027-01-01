import { DesignationRefusal } from '#/operations/designate.service.ts'

/**
 * What setup prints when it stops. Driver diagnostics and transport errors may carry
 * configuration or a token, so only a stable refusal code is ever named.
 */
export function setupRefusal(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  // Rule names from this repository's own list, never the server's words.
  const missing = error instanceof DesignationRefusal ? error.missing : []
  const named = missing.length > 0 ? `: ${missing.join(', ')}` : ''
  const code = /^[a-z_]+$/.test(message) ? ` (${message}${named})` : ''
  return `Development setup refused${code}; inspect owned state and PostgreSQL. No retained data was removed.\n`
}
