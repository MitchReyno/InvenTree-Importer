import Fastify from 'fastify'
import type { CatalogueSearchDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { deferred } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { afterEach, assert, describe, test, vi, type TestContext } from 'vitest'
import type { CatalogueReader } from '#/capture/catalogue.ts'
import { CaptureError } from '#/capture/model.ts'
import type { DevConfig } from '#/config.ts'
import { systemClock } from '#/time/clock.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import type { LookupReaders } from './inventree.service.ts'
import { catalogueLookupServer, registerCatalogueLookups } from './serve.service.ts'

useSystemClock()

// Capture's own command and target check, each covered by its own tests.
const capture = vi.hoisted(() => ({
  observe: async (_batch: string, _key: string, observation: { id: string }): Promise<unknown> =>
    observation,
  context: async () => {},
}))
vi.mock('#/capture/capture.service.ts', () => ({
  captureService: () => ({
    observeMissing: async (batch: string, key: string, [observation]: [{ id: string }]) => [
      await capture.observe(batch, key, observation),
    ],
  }),
}))
vi.mock('#/capture/target-context.service.ts', () => ({
  requireCurrentTargetContext: () => capture.context(),
}))

const config = {
  actorId: testId('9', 1),
  targetId: testId('9', 2),
  targetContextId: testId('9', 3),
} as DevConfig

const memory = {
  kind: 'category' as const,
  pk: '12',
  name: 'Memory',
  description: '',
  path: 'ICs/Memory',
  parent_pk: null,
  structural: false,
}

type Pending = { id: string; query?: string; pk?: string }

/** The table as the server reads and settles it, by lookup ID. */
function table(t: TestContext, pending: Pending[]) {
  const logs = captureLogs(t)
  const settled = new Map<string, unknown[]>()
  const state = { broken: false }
  const { pool } = fakePool([
    {
      match: /^select/i,
      reply: () => {
        if (state.broken) {
          throw new Error('read_refused')
        }
        return pending
          .filter(({ id }) => !settled.has(id))
          .map(({ id, query, pk }) => [
            id,
            testId('b', 1),
            'category',
            query ?? null,
            pk ?? null,
            null,
          ])
      },
    },
    {
      match: /^update/i,
      reply: (values) => {
        const { id } = pending.find((item) => values.includes(item.id))!
        settled.set(id, [...values])
        return []
      },
    },
  ])
  const outcome = (id: string) => settled.get(id)?.[0]
  return { pool, settled, outcome, state, events: () => logs.records.map(({ event }) => event) }
}

const searchAnswer = (
  query: string,
  more: Partial<CatalogueSearchDto> = {},
): CatalogueSearchDto => ({
  model: 'category',
  target_context_id: testId('9', 3),
  query,
  results: [memory],
  coverage: { loaded: 1, total: 4, truncated: true },
  exact_id: { status: 'not_requested' },
  ...more,
})

const catalogue = (more: Partial<CatalogueReader> = {}): LookupReaders => ({
  match: {} as LookupReaders['match'],
  link: async () => 'not_found',
  catalogue: {
    search: async (_model, query) => searchAnswer(query),
    record: async () => ({ status: 'found', record: memory }),
    ...more,
  },
})

const [FIRST, SECOND, THIRD] = [1, 2, 3].map((n) => testId('c', n))

describe('answering sessions’ catalogue lookups', () => {
  afterEach(() => {
    capture.observe = async (_batch, _key, observation) => observation
    capture.context = async () => {}
  })

  async function answered(t: TestContext, lookup: Pending, reader?: LookupReaders) {
    const held = table(t, [lookup])
    const server = catalogueLookupServer(held.pool, config, reader)
    await server.pass()
    await server.idle()
    return held
  }

  test('a search keeps each match and how many there are', async (t) => {
    const held = await answered(t, { id: FIRST, query: 'memory' }, catalogue())
    assert.strictEqual(held.outcome(FIRST), 'answered')
    assert.include(
      held.settled.get(FIRST)!,
      JSON.stringify([{ pk: '12', name: 'Memory', path: 'ICs/Memory', structural: false }]),
    )
    assert.include(held.settled.get(FIRST)!, 4)
  })

  test('a read saves the category once, under the lookup’s own key', async (t) => {
    const saves: unknown[] = []
    capture.observe = async (batch, key, observation) => {
      saves.push([batch, key, observation])
      return observation
    }
    const held = await answered(t, { id: FIRST, pk: '12' }, catalogue())
    assert.strictEqual(held.outcome(FIRST), 'answered')
    assert.strictEqual(saves.length, 1)
    const [batch, key, observation] = saves[0] as [string, string, object]
    assert.deepEqual([batch, key], [testId('b', 1), FIRST])
    assert.deepInclude(observation, { pk: '12', path: 'ICs/Memory', structural: false })
  })

  test('each way a read gives no reference is told apart', async (t) => {
    const read = (record: unknown) =>
      catalogue({ record: async () => record as Awaited<ReturnType<CatalogueReader['record']>> })
    const parent = { status: 'found', record: { ...memory, structural: true } }
    const cases = [
      ['not_found', read({ status: 'not_found' })],
      ['parent_only', read(parent)],
      ['unavailable', read({ status: 'unavailable' })],
      ['unavailable', undefined],
    ] as const
    for (const [state, reader] of cases) {
      const held = await answered(t, { id: FIRST, pk: '12' }, reader)
      assert.strictEqual(held.outcome(FIRST), state)
    }
  })

  test('a full batch is told apart from another refusal, which is logged', async (t) => {
    capture.observe = async () => {
      throw new CaptureError(409, 'capture_capacity')
    }
    assert.strictEqual(
      (await answered(t, { id: FIRST, pk: '12' }, catalogue())).outcome(FIRST),
      'full',
    )
    capture.observe = async () => {
      throw new CaptureError(409, 'batch_archived')
    }
    const held = await answered(t, { id: FIRST, pk: '12' }, catalogue())
    assert.strictEqual(held.outcome(FIRST), 'unavailable')
    assert.include(held.events(), 'catalogue_lookup_failed')
  })

  test('an answer from a target since changed is dropped', async (t) => {
    let checks = 0
    capture.context = async () => {
      checks += 1
      if (checks > 1) {
        throw new CaptureError(409, 'target_context_changed')
      }
    }
    const held = await answered(t, { id: FIRST, query: 'memory' }, catalogue())
    assert.strictEqual(held.outcome(FIRST), 'unavailable')
  })

  test('two run at once, and the next starts when one ends', async (t) => {
    const held = table(
      t,
      [FIRST, SECOND, THIRD].map((id) => ({ id, query: 'memory' })),
    )
    const answers = [deferred<void>(), deferred<void>(), deferred<void>()]
    let started = 0
    const reader = catalogue({
      search: async (_model, query) => {
        await answers[started++]!.promise
        const coverage = { loaded: 0, total: 0, truncated: false }
        return searchAnswer(query, { results: [], coverage })
      },
    })
    const server = catalogueLookupServer(held.pool, config, reader)
    await server.pass()
    await server.pass()
    await vi.waitFor(() => assert.strictEqual(started, 2))
    answers[0]!.resolve()
    await vi.waitFor(() => assert.strictEqual(held.settled.size, 1))
    await server.pass()
    await vi.waitFor(() => assert.strictEqual(started, 3))
    answers[1]!.resolve()
    answers[2]!.resolve()
    await server.idle()
    assert.strictEqual(held.settled.size, 3)
  })

  test('failing reads of the table are logged once, and so is their end', async (t) => {
    const held = table(t, [])
    const server = catalogueLookupServer(held.pool, config, catalogue())
    held.state.broken = true
    await server.pass()
    await server.pass()
    held.state.broken = false
    await server.pass()
    assert.deepEqual(held.events(), [
      'catalogue_lookup_poll_failed',
      'catalogue_lookup_poll_recovered',
    ])
  })

  test('the web process polls while it serves, and stops with it', async (t) => {
    const held = table(t, [{ id: FIRST, query: 'memory' }])
    const app = Fastify()
    const waits: (() => void)[] = []
    registerCatalogueLookups(app, held.pool, config, catalogue(), {
      ...systemClock,
      after: (_ms, fire) => {
        waits.push(fire)
        return () => waits.splice(waits.indexOf(fire), 1)
      },
    })
    await app.ready()
    waits.shift()!()
    await vi.waitFor(() => assert.strictEqual(held.settled.size, 1))
    await vi.waitFor(() => assert.strictEqual(waits.length, 1))
    await app.close()
    assert.deepEqual(waits, [])
  })
})
