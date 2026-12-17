import { assert, describe, test } from 'vitest'
import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { refreshModelCatalog } from './api.service.ts'

describe('model catalogue API service', () => {
  const config = {
    actorId: '50000000-0000-4000-8000-000000000005',
    targetId: 'a0000000-0000-4000-8000-00000000000a',
    targetContextId: '60000000-0000-4000-8000-000000000006',
    profileId: 'native-agent/2',
  } as ProcessingConfig

  /** A scope with no settings saved, whose stored function answers `stale`. */
  function scopeAnswering(stale: boolean) {
    return fakePool([
      { match: 'agent_provider_settings', reply: () => [] },
      { match: 'request_model_catalog_refresh', reply: () => [{ stale }] },
    ])
  }

  test('a refresh on a host profile asks for a read of the provider’s method and marks nothing', async () => {
    const scope = scopeAnswering(false)

    const receipt = await refreshModelCatalog(scope.pool as unknown as Pool, config, {
      provider: 'codex',
    })

    assert.deepEqual(receipt, {
      provider: 'codex',
      authentication: 'subscription',
      stale_sign_in: false,
    })
    const asked = scope.queries.filter((query) =>
      query.text.includes('request_model_catalog_refresh'),
    )
    assert.deepEqual(
      asked.map((query) => query.values),
      [[config.actorId, config.targetId, config.targetContextId, 'codex', 'subscription', false]],
    )
    assert.deepEqual(scope.unknown, [])
  })

  test('the receipt says the list is still marked when the stored function reports it', async () => {
    const scope = scopeAnswering(true)

    const receipt = await refreshModelCatalog(scope.pool as unknown as Pool, config, {
      provider: 'claude',
    })

    assert.strictEqual(receipt.stale_sign_in, true)
    assert.strictEqual(receipt.provider, 'claude')
  })
})
