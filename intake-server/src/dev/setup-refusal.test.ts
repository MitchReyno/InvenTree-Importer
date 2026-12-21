import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { setupRefusal } from './setup-refusal.ts'

useSystemClock()

describe('setup-refusal', () => {
  const EARLIER = new Error('development_state_earlier_effects_build')

  test('an earlier effects build names its namespace directory to delete or move, on any server', () => {
    const printed = setupRefusal(EARLIER, '/private/state/app-0123')
    assert.strictEqual(
      printed,
      'Development setup refused (development_state_earlier_effects_build); this mock namespace holds an effects build from before plan 4, which setup does not migrate. ' +
        'Stop pnpm dev, delete or move the namespace directory /private/state/app-0123, then start again: setup makes a new namespace there (docs/development.md). ' +
        'No retained data was removed.\n',
    )
  })

  test('without a known directory, the earlier build names INTAKE_APP_STATE', () => {
    const printed = setupRefusal(EARLIER, undefined)
    assert.include(printed, 'delete or move the INTAKE_APP_STATE directory, then start again')
  })

  test('any other refusal names only its code, and a message that is not a code is left out', () => {
    assert.strictEqual(
      setupRefusal(new Error('development_target_binding_changed'), '/private/state/app-0123'),
      'Development setup refused (development_target_binding_changed); inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
    assert.strictEqual(
      setupRefusal(new Error('connect to postgres://u:secret@host failed'), undefined),
      'Development setup refused; inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
  })
})
