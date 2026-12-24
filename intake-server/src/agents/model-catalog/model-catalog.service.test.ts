import type { AgentCatalogModelDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { fakeModelCatalog } from '#test/support/fake-model-catalog.ts'
import {
  beginCatalogRead,
  CATALOG_MAX_AGE_MS,
  CATALOG_RETRY_MS,
  catalogReadDue,
  clearCatalogRequest,
  clearStaleReads,
  deferCatalogDiscovery,
  endCatalogDiscovery,
  observeCatalogGeneration,
  publishCatalogRead,
  readCatalogRows,
  recordCatalogFailure,
  requestCatalogRefresh,
  type CatalogRow,
  type PublishedRead,
} from './model-catalog.service.ts'

const KEY = { provider: 'claude', authentication: 'subscription' } as const
const NOW = new Date('2026-01-01T00:00:00.000Z')
const LATER = new Date('2026-01-01T00:01:00.000Z')
const MODELS: AgentCatalogModelDto[] = [
  {
    id: 'claude-opus-5',
    name: 'Claude Opus 5',
    older: false,
    default: true,
    efforts: [],
    default_effort: null,
    usable: null,
  },
]
const READ: PublishedRead = {
  source: 'cli',
  readIn: 'vm',
  models: MODELS,
  cliVersion: '2.1.319',
  generation: 'first',
}

function world() {
  const { pool: db } = fakeModelCatalog(() => NOW)
  const scope = FAKE_BINDING
  const row = async () => (await readCatalogRows(db, scope))[0]!
  const begin = () => beginCatalogRead(db, scope, KEY, 'vm', NOW)
  const observe = (generation: string) => observeCatalogGeneration(db, scope, KEY, generation, NOW)
  const publish = (
    started: Awaited<ReturnType<typeof begin>>,
    current: string | null = 'first',
    read: Partial<PublishedRead> = {},
  ) => publishCatalogRead(db, scope, KEY, { ...READ, ...read }, started, current, LATER)
  return {
    begin,
    db,
    observe,
    publish,
    request: () => requestCatalogRefresh(db, scope, KEY),
    row,
    scope,
  }
}

describe('model-catalog.service', () => {
  describe('a read', () => {
    test('is shown as running, then stores its list', async () => {
      const { begin, publish, row } = world()
      const started = await begin()
      assert.deepInclude(await row(), { ...KEY, models: null, readingIn: 'vm', readingSince: NOW })

      assert.strictEqual(await publish(started), 'published')

      assert.deepEqual(await row(), {
        ...KEY,
        models: MODELS,
        cliVersion: '2.1.319',
        source: 'cli',
        readIn: 'vm',
        attemptIn: 'vm',
        readingIn: null,
        readAt: LATER,
        attemptedAt: LATER,
        failure: null,
        refreshRequestedAt: null,
        readingSince: null,
        signInGeneration: 'first',
        latestGeneration: 'first',
        staleSignIn: false,
      })
    })

    test('answers the request it started from, and not one made since', async () => {
      const { begin, publish, request, row } = world()
      await request()
      await publish(await begin())
      assert.isNull((await row()).refreshRequestedAt)

      const started = await begin()
      await request()
      await publish(started)
      assert.deepEqual((await row()).refreshRequestedAt, NOW)
    })

    test('is discarded once a sign-in change was seen, or its own was another’s', async () => {
      const moved = world()
      const started = await moved.begin()
      await moved.observe('second')
      assert.strictEqual(await moved.publish(started), 'discarded')
      assert.isNull((await moved.row()).models)

      const other = world()
      assert.strictEqual(await other.publish(await other.begin(), 'second'), 'discarded')
      assert.deepInclude(await other.row(), { models: null, latestGeneration: 'second' })

      const unnamed = await other.publish(await other.begin(), 'second', { generation: null })
      assert.strictEqual(unnamed, 'discarded', 'it names no sign-in')
    })

    test('without a fence, stores what a reader with no sign-in listed', async () => {
      const { begin, observe, publish, row } = world()
      await observe('first')

      assert.strictEqual(await publish(await begin(), null, { generation: null }), 'published')
      assert.deepInclude(await row(), {
        models: MODELS,
        signInGeneration: null,
        latestGeneration: 'first',
        staleSignIn: false,
      })
    })

    test('that lists nothing keeps the stored list, under the same fence', async () => {
      const { begin, observe, publish, row } = world()
      await publish(await begin())

      assert.strictEqual(await publish(await begin(), 'first', { notListed: true }), 'published')
      assert.deepInclude(await row(), { models: MODELS, failure: 'not_listed' })

      const started = await begin()
      await observe('second')
      assert.strictEqual(await publish(started, 'second', { notListed: true }), 'discarded')
    })

    test('that fails keeps the stored list, and says where it failed', async () => {
      const { begin, db, publish, row, scope } = world()
      await publish(await begin(), 'first', { readIn: 'host' })

      await recordCatalogFailure(db, scope, KEY, 'timeout', await begin(), LATER)

      assert.deepInclude(await row(), {
        models: MODELS,
        readIn: 'host',
        failure: 'timeout',
        attemptIn: 'vm',
        readingSince: null,
      })
    })
  })

  describe('a sign-in', () => {
    test('seen first is no change; another marks the list stale and asks for a read', async () => {
      const { observe, row } = world()

      assert.isFalse(await observe('first'))
      assert.isFalse(await observe('first'))
      assert.deepInclude(await row(), { staleSignIn: false, refreshRequestedAt: null })

      assert.isTrue(await observe('second'))
      assert.deepInclude(await row(), { staleSignIn: true, refreshRequestedAt: NOW })
      assert.isFalse(await observe('second'))
      assert.isTrue((await row()).staleSignIn, 'until a read of its own')
    })

    test('a list read under another one is stale, though no change was seen', async () => {
      const { begin, db, observe, publish, row, scope } = world()
      await publish(await begin())
      await observe('second')
      await endCatalogDiscovery(db, scope, KEY, await begin())
      assert.isFalse((await row()).staleSignIn)

      assert.isFalse(await observe('second'))

      assert.isTrue((await row()).staleSignIn)
    })

    test('the API hears whether the list it asks to refresh is stale', async () => {
      const { observe, request } = world()
      assert.isFalse(await request())

      await observe('first')
      await observe('second')

      assert.isTrue(await request())
    })
  })

  describe('a discovery of the guest’s default', () => {
    test('that got an answer settles its request and the sign-in; a busy one waits', async () => {
      const { begin, db, observe, request, row, scope } = world()
      await observe('first')
      await observe('second')
      await request()

      await begin()
      await deferCatalogDiscovery(db, scope, KEY)
      assert.deepInclude(await row(), {
        readingSince: null,
        refreshRequestedAt: NOW,
        staleSignIn: true,
      })

      await endCatalogDiscovery(db, scope, KEY, await begin())
      assert.deepInclude(await row(), {
        readingSince: null,
        refreshRequestedAt: null,
        staleSignIn: false,
      })
    })
  })

  test('a request nothing can answer is cleared, as is a read its worker never ended', async () => {
    const { begin, db, request, row, scope } = world()
    await request()
    await begin()

    await clearStaleReads(db, { ...scope, actorId: testId('9', 9) })
    assert.deepEqual((await row()).readingSince, NOW, 'another operator’s worker')
    await clearStaleReads(db, scope)
    assert.deepInclude(await row(), { readingSince: null, refreshRequestedAt: NOW })

    await clearCatalogRequest(db, scope, KEY)
    assert.isNull((await row()).refreshRequestedAt)
  })

  describe('when a list is due', () => {
    const ago = (ms: number) => new Date(NOW.getTime() - ms)
    const due = (change: Partial<CatalogRow>) =>
      catalogReadDue(
        {
          refreshRequestedAt: null,
          readAt: ago(0),
          attemptedAt: ago(0),
          attemptIn: 'vm',
          failure: null,
          ...change,
        } as CatalogRow,
        NOW,
        'vm',
      )

    test('one never read or asked for is due at once', () => {
      assert.isTrue(catalogReadDue(undefined, NOW, 'vm'))
      assert.isTrue(due({ refreshRequestedAt: NOW }))
      assert.isTrue(due({ readAt: null, attemptedAt: null }))
      assert.isFalse(due({}))
    })

    test('one read is due again after twelve hours', () => {
      assert.isFalse(due({ readAt: ago(CATALOG_MAX_AGE_MS - 1) }))
      assert.isTrue(due({ readAt: ago(CATALOG_MAX_AGE_MS) }))
    })

    test('one that failed is tried again after five minutes', () => {
      for (const readAt of [ago(CATALOG_MAX_AGE_MS / 2), null]) {
        const failed = { failure: 'timeout', readAt } as const
        assert.isFalse(due({ ...failed, attemptedAt: ago(CATALOG_RETRY_MS - 1) }))
        assert.isTrue(due({ ...failed, attemptedAt: ago(CATALOG_RETRY_MS) }))
      }
    })

    test('a provider that lists none waits the full age, but only on the same route', () => {
      const none = {
        failure: 'not_listed',
        readAt: null,
        attemptedAt: ago(CATALOG_RETRY_MS),
      } as const
      assert.isFalse(due(none))
      assert.isTrue(due({ ...none, attemptIn: 'host' }))
      assert.isTrue(due({ ...none, attemptedAt: ago(CATALOG_MAX_AGE_MS) }))
    })
  })
})
