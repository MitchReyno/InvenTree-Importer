import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { processingFixture } from '#test/support/processing.ts'
import type { BridgeProviderStatuses } from '#/agents/shared-vm/coordinator.ts'
import {
  type DisplayProviderStatuses,
  requestProviderStatus,
  serveProviderStatusRequests,
} from './provider-status-channel.ts'

useSystemClock()

describe('provider-status-channel', () => {
  const checkedAt = '2026-11-24T00:10:58.000Z'
  const statuses: BridgeProviderStatuses = {
    claude: {
      state: 'not_saved',
      revision: '9f7a2b3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c',
      checked_at: checkedAt,
    },
    codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
  }

  test(
    'a request crosses the database to the worker and back, saying whether it reads alone',
    { timeout: 90000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
      own(() => fixture.dispose())
      const asked: boolean[] = []
      const worker = serveProviderStatusRequests(
        fixture.runner.pool,
        fixture.config,
        async (_budgetMs, alone) => {
          asked.push(alone)
          return statuses
        },
      )
      // Released before the fixture, whose cleanup waits for the worker's connection.
      own(() => worker.close())
      // The worker's LISTEN may not be up yet, and a request it misses goes unanswered.
      let first = await requestProviderStatus(fixture.api.pool, fixture.config, 300)
      for (let i = 0; i < 50 && !first; i++) {
        first = await requestProviderStatus(fixture.api.pool, fixture.config, 300)
      }
      // Display states only: Claude's revision stays with the worker.
      const shown: DisplayProviderStatuses = {
        claude: { state: 'not_saved', checked_at: checkedAt },
        codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
      }
      assert.deepEqual(first, shown)

      asked.length = 0
      assert.deepEqual(await requestProviderStatus(fixture.api.pool, fixture.config), shown)
      assert.deepEqual(
        await requestProviderStatus(fixture.api.pool, fixture.config, undefined, true),
        shown,
      )
      assert.deepEqual(asked, [false, true])

      // A request signed with another secret is not read, so nothing answers it.
      const other = { ...fixture.config, channelSecret: 'another-secret-for-the-status-exchange' }
      assert.strictEqual(await requestProviderStatus(fixture.api.pool, other, 300), undefined)
      assert.deepEqual(asked, [false, true])
    },
  )
})
