import { assert, describe, test } from 'vitest'
import { requiredPrivileges } from '#/db/grant-plan.ts'
import { accessGrantPlan } from './grants.ts'

describe('access grants', () => {
  const held = requiredPrivileges(accessGrantPlan())

  test('a binding can be added and read, never changed or removed', () => {
    const binding = held.filter(({ object }) => object === 'operator_identity')
    assert.deepStrictEqual(
      binding.map(({ privilege }) => privilege),
      ['SELECT', 'INSERT'],
    )
  })

  test('a session’s owner, key and age can’t be rewritten', () => {
    const columns = held
      .filter(({ object, privilege }) => object === 'access_session' && privilege === 'UPDATE')
      .map(({ column }) => column)
    assert.deepStrictEqual(columns, [
      'last_used_at',
      'sealed_tokens',
      'token_expires_at',
      'refresh_started_at',
      'check_result',
      'check_missing',
      'check_needed',
      'check_started_at',
      'check_completed_at',
    ])
  })
})
