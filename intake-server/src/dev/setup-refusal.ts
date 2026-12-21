type Env = Readonly<Record<string, string | undefined>>

/**
 * What to do about a refusal whose cause is known, in place of the general advice. The reset
 * wipes only the shared database server; a namespace on the server `INTAKE_DEV_ADMIN_URL` names
 * stays where it is (`pg-identity.ts`'s `serverIdentity`), so only a new state directory helps.
 */
function remedy(code: string, env: Env) {
  if (code !== 'development_state_earlier_effects_build') {
    return undefined
  }
  const fix = env.INTAKE_DEV_ADMIN_URL
    ? 'Its database is on the server INTAKE_DEV_ADMIN_URL names, which the shared-server wipe never reaches: stop pnpm dev and choose a new INTAKE_APP_STATE'
    : 'Stop pnpm dev and wipe the intake dev databases with `pnpm inventree:dev reset --yes --database-server`, or choose a new INTAKE_APP_STATE'
  return `this mock namespace holds an effects build from before plan 4, which setup does not migrate. ${fix}, then start again (docs/development.md)`
}

/**
 * What setup prints when it stops. Driver diagnostics and transport errors may carry
 * configuration or a token, so only a stable refusal code is ever named.
 */
export function setupRefusal(error: unknown, env: Env) {
  const message = error instanceof Error ? error.message : ''
  const known = /^[a-z_]+$/.test(message)
  const code = known ? ` (${message})` : ''
  const advice = (known && remedy(message, env)) || 'inspect owned state and PostgreSQL'
  return `Development setup refused${code}; ${advice}. No retained data was removed.\n`
}
