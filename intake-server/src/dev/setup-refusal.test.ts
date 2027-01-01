import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { DesignationRefusal } from '#/operations/designate.service.ts'
import { setupRefusal } from './setup-refusal.ts'

useSystemClock()

describe('setup-refusal', () => {
  test('a refusal names only its code, and a message that is not a code is left out', () => {
    assert.strictEqual(
      setupRefusal(new Error('invalid_dev_profile')),
      'Development setup refused (invalid_dev_profile); inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
    assert.strictEqual(
      setupRefusal(new Error('connect to postgres://u:secret@host failed')),
      'Development setup refused; inspect owned state and PostgreSQL. No retained data was removed.\n',
    )
  })

  test('a writer without enough permissions is told which it lacks', () => {
    assert.match(
      setupRefusal(
        new DesignationRefusal('designation_permission_missing', ['part.add', 'stock.add']),
      ),
      /^Development setup refused \(designation_permission_missing: part\.add, stock\.add\);/,
    )
  })
})
