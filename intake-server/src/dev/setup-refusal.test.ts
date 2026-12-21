import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { setupRefusal } from './setup-refusal.ts'

useSystemClock()

describe('setup-refusal', () => {
  const EARLIER = new Error('development_state_earlier_effects_build')

  test('on the shared database server, an earlier effects build names the reset that wipes it', () => {
    const printed = setupRefusal(EARLIER, {})
    assert.match(printed, /^Development setup refused \(development_state_earlier_effects_build\)/)
    assert.include(printed, 'pnpm inventree:dev reset --yes --database-server')
    assert.include(printed, 'INTAKE_APP_STATE')
    assert.include(printed, 'docs/development.md')
    assert.include(printed, 'No retained data was removed.')
  })

  test('on a server INTAKE_DEV_ADMIN_URL names, which the reset never reaches, it names only a new INTAKE_APP_STATE', () => {
    const admin = 'postgres://owner:hunter2-admin@127.0.0.1:55433/postgres'
    const printed = setupRefusal(EARLIER, { INTAKE_DEV_ADMIN_URL: admin })
    assert.match(printed, /^Development setup refused \(development_state_earlier_effects_build\)/)
    assert.notInclude(printed, 'reset')
    assert.notInclude(printed, 'hunter2-admin')
    assert.notInclude(printed, '55433')
    assert.include(printed, 'INTAKE_DEV_ADMIN_URL')
    assert.include(printed, 'new INTAKE_APP_STATE')
    assert.include(printed, 'docs/development.md')
    assert.include(printed, 'No retained data was removed.')
  })

  test('any other refusal names only its code, and a message that is not a code is left out', () => {
    assert.strictEqual(
      setupRefusal(new Error('development_target_binding_changed'), {}),
      'Development setup refused (development_target_binding_changed); inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
    assert.strictEqual(
      setupRefusal(new Error('connect to postgres://u:secret@host failed'), {}),
      'Development setup refused; inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
  })
})
