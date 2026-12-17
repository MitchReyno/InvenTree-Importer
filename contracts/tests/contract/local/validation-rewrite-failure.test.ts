import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import { schemas, validate, validationIssues } from '../../../src/index.ts'

// Its own file: the registry gains the contract before this process validates anything.
test('a rewrite that fails leaves every contract on its original schema', () => {
  const registry = schemas as unknown as Record<string, unknown>
  // A schema whose keys cannot even be listed makes the rewrite itself fail.
  registry.Trap = new Proxy(
    { type: 'string' },
    {
      ownKeys() {
        throw new Error('trap_keys')
      },
    },
  )

  assert.throws(() => validate('Trap' as keyof typeof schemas, 'x'), /trap_keys/)
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
  assert.throws(() => validate('ProcessingInputV7', {}), /invalid_contract/)
  assert.ok(validationIssues('Health', {}).length > 0)
})
