import { assert, describe, test } from 'vitest'
import { MAX_RETURN_PATH_LENGTH, SignInBootstrap } from './access.ts'
import { validate } from './index.ts'

describe('access contracts', () => {
  const served = {
    actor_id: '00000000-0000-4000-8000-000000000001',
    target_id: '00000000-0000-4000-8000-000000000002',
    target_context_id: '00000000-0000-4000-8000-000000000003',
    mutation_enabled: false,
    csrf_token: null,
  }
  const development = {
    ...served,
    mode: 'development-key',
    banner: 'Single-operator development mode — not a verified human session',
    status: 'setup_required',
    permission_gate: 'not_checked',
  }

  test('each mode has its own bootstrap, and neither borrows the other’s claims', () => {
    validate('Bootstrap', development)
    for (const { const: status } of SignInBootstrap.properties.status.anyOf) {
      validate('Bootstrap', {
        ...served,
        mode: 'inventree-login',
        status,
        missing_permissions: status === 'access_denied' ? ['stock.change'] : [],
      })
    }
    for (const mixed of [
      { ...development, status: 'sign_in_required' },
      { ...development, permission_gate: 'deferred_T11' },
      { ...served, mode: 'inventree-login', status: 'configured' },
      {
        ...served,
        mode: 'inventree-login',
        status: 'access_denied',
        missing_permissions: ['Stock'],
      },
      { ...development, mode: 'inventree-login', status: 'sign_in_required' },
    ]) {
      assert.throws(() => validate('Bootstrap', mixed), 'invalid_contract')
    }
  })

  test('a sign-in names a bounded page of this app', () => {
    validate('SignInStart', { return_path: '/' })
    for (const return_path of [
      '',
      'batches',
      'https://evil.example',
      `/${'x'.repeat(MAX_RETURN_PATH_LENGTH)}`,
    ]) {
      assert.throws(() => validate('SignInStart', { return_path }), 'invalid_contract')
    }
  })
})
