/**
 * What setup prints when it stops. Driver diagnostics and transport errors may carry
 * configuration or a token, so only a stable refusal code is ever named.
 */
export function setupRefusal(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const code = /^[a-z_]+$/.test(message) ? ` (${message})` : ''
  return `Development setup refused${code}; inspect owned state and PostgreSQL. No retained data was removed.\n`
}
