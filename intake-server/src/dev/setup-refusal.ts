/**
 * What to do about a refusal whose cause is known. An earlier mock is replaced by removing its
 * directory, which works on any database server: setup then makes a new namespace there, and
 * `newState` refuses to start over leftover files, so the whole directory has to go.
 */
function remedy(code: string, root: string | undefined) {
  if (code !== 'development_state_earlier_effects_build') {
    return undefined
  }
  const directory = root ? `the namespace directory ${root}` : 'the INTAKE_APP_STATE directory'
  return (
    'this mock namespace holds an effects build from before plan 4, which setup does not migrate. ' +
    `Stop pnpm dev, delete or move ${directory}, then start again: setup makes a new namespace there (docs/development.md)`
  )
}

/**
 * What setup prints when it stops. Driver diagnostics and transport errors may carry
 * configuration or a token, so only a stable refusal code is ever named, with the namespace
 * directory (`INTAKE_APP_STATE`) when the remedy is to remove it.
 */
export function setupRefusal(error: unknown, root: string | undefined) {
  const message = error instanceof Error ? error.message : ''
  const known = /^[a-z_]+$/.test(message)
  const code = known ? ` (${message})` : ''
  const advice = (known && remedy(message, root)) || 'inspect owned state and PostgreSQL'
  return `Development setup refused${code}; ${advice}. No retained data was removed.\n`
}
