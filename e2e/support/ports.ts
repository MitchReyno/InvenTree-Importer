/** The app's port, which the fixture checks is free before it allocates anything. */
export const appPort = port('E2E_APP_PORT', 4350)
/** Where the fixture serves the journeys' seeds; Playwright waits on its stdout, not this port. */
export const readyPort = port('E2E_READY_PORT', 4351)

function port(name: string, fallback: number) {
  const value = process.env[name]
  if (value === undefined || value === '') {
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
    throw new Error(`e2e_port_invalid: ${name}`)
  }
  return parsed
}
