import { assert, describe, test } from 'vitest'
import { applyChildEnvironment } from './supervisor.ts'

describe('the apply child’s environment', () => {
  test('it trusts what the runner trusts, and gets no secret', () => {
    const runner = { PATH: '/bin', INTAKE_DATABASE_URL: 'postgres://secret', NODE_OPTIONS: '--x' }
    assert.deepStrictEqual(applyChildEnvironment(runner), { PATH: '/bin' })
    assert.deepStrictEqual(
      applyChildEnvironment({ ...runner, NODE_EXTRA_CA_CERTS: '/authority.pem' }),
      { PATH: '/bin', NODE_EXTRA_CA_CERTS: '/authority.pem' },
    )
  })
})
