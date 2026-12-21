import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { setupRefusal } from './setup-refusal.ts'

useSystemClock()

describe('setup-refusal', () => {
  test('an earlier effects build names the reset that wipes the intake dev databases', () => {
    const printed = setupRefusal(new Error('development_state_earlier_effects_build'))
    assert.match(printed, /^Development setup refused \(development_state_earlier_effects_build\)/)
    assert.include(printed, 'pnpm inventree:dev reset --yes --database-server')
    assert.include(printed, 'INTAKE_APP_STATE')
    assert.include(printed, 'docs/development.md')
    assert.include(printed, 'No retained data was removed.')
  })

  test('any other refusal names only its code, and a message that is not a code is left out', () => {
    assert.strictEqual(
      setupRefusal(new Error('development_target_binding_changed')),
      'Development setup refused (development_target_binding_changed); inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
    assert.strictEqual(
      setupRefusal(new Error('connect to postgres://u:secret@host failed')),
      'Development setup refused; inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
  })
})
