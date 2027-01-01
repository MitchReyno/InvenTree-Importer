import { assert, describe, test } from 'vitest'
import { serviceProvider } from './greeting.ts'

describe('greeting', () => {
  test('a greeting of exactly `ready` and a known provider names that provider', () => {
    assert.strictEqual(serviceProvider({ ready: 'service/1', provider: 'claude' }), 'claude')
    assert.strictEqual(serviceProvider({ ready: 'service/1', provider: 'codex' }), 'codex')
  })

  test('any other provider or field is refused', () => {
    const refused = [
      { ready: 'service/1' },
      { ready: 'service/1', provider: 'other' },
      { ready: 'service/1', provider: null },
      { ready: 'service/1', provider: ['claude'] },
      { provider: 'claude' },
      { ready: 'service/1', provider: 'claude', extra: true },
    ]
    for (const greeting of refused) {
      assert.throws(
        () => serviceProvider(greeting),
        'runner_protocol_mismatch',
        undefined,
        JSON.stringify(greeting),
      )
    }
  })
})
