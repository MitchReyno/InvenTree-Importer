/** What to do about a refusal whose cause is known, in place of the general advice. */
const REMEDIES = new Map([
  [
    'development_state_earlier_effects_build',
    'this mock namespace holds an effects build from before plan 4, which setup does not migrate. ' +
      'Stop pnpm dev and wipe the intake dev databases with `pnpm inventree:dev reset --yes --database-server`, ' +
      'or choose a new INTAKE_APP_STATE, then start again (docs/development.md)',
  ],
])

/**
 * What setup prints when it stops. Driver diagnostics and transport errors may carry
 * configuration or a token, so only a stable refusal code is ever named.
 */
export function setupRefusal(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const code = /^[a-z_]+$/.test(message) ? ` (${message})` : ''
  const advice = REMEDIES.get(message) ?? 'inspect owned state and PostgreSQL'
  return `Development setup refused${code}; ${advice}. No retained data was removed.\n`
}
