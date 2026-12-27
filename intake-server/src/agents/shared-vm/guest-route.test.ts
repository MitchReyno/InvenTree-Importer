import { assert, describe, test } from 'vitest'
import { guestRoute, reapCommand, routeKey } from './guest-route.ts'

describe('guest-route', () => {
  const claude = { provider: 'claude', authentication: 'subscription' } as const
  const codexKey = { provider: 'codex', authentication: 'api_key' } as const

  test('a VM manifest names the route of its provider and sign-in method', () => {
    const subscription = guestRoute({ profile_id: 'shared-vm-agent/4', agent: claude })
    assert.deepEqual(subscription, { kind: claude, providerRoute: 'claude' })
    assert.strictEqual(routeKey(subscription), 'claude:tools')

    const key = guestRoute({ profile_id: 'shared-vm-agent/4', agent: codexKey })
    assert.deepEqual(key, { kind: codexKey, providerRoute: 'codex-key' })
    assert.strictEqual(routeKey(key), 'codex-key:tools')
  })

  test('a manifest no guest runs has no route', () => {
    for (const manifest of [
      { profile_id: 'synthetic-session/1' },
      { profile_id: 'synthetic-session/1', agent: claude },
      { profile_id: 'native-agent/3', agent: claude },
      { profile_id: 'shared-vm-agent/1', agent: claude },
      { profile_id: 'shared-vm-agent/4' },
      { profile_id: 'shared-vm-agent/4', agent: { ...claude, provider: 'other' } },
      { profile_id: 'shared-vm-agent/4', agent: { ...claude, authentication: 'other' } },
    ]) {
      assert.throws(() => guestRoute(manifest), /^runner_profile_refused$/)
    }
  })

  test('an earlier command is asked about only when a guest could have run it', () => {
    const command = { turn: '1', manifest: { profile_id: 'shared-vm-agent/4', agent: claude } }
    assert.deepEqual(reapCommand(JSON.stringify(command)), command)

    for (const text of [
      'not json',
      'null',
      '[]',
      '{}',
      JSON.stringify({ manifest: { profile_id: 'synthetic-session/1' } }),
      JSON.stringify({ manifest: { profile_id: 'shared-vm-agent/1', agent: claude } }),
    ]) {
      assert.isUndefined(reapCommand(text), text)
    }
  })
})
