import { testId } from '@invimport/contracts/testing'
import type { TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { executorRun, ownedProfile } from '#test/support/executor-run.ts'
import {
  journalCreate,
  MEDIA_PLAN,
  RUN,
  STOCK_PLAN,
  stockLine,
} from '#test/support/fake-executor.ts'
import { orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import type { AnswerInstead, StockRequest } from '#test/support/fake-stock-server.ts'
import { executeRun, requireRunProfile, type ApplyDependencies } from './apply.service.ts'
import { cancelRun, selectRecovery, snapshot } from './authority.service.ts'
import { retainSupportedIndex } from './effects/effects-index.service.ts'
import { stockBytes } from './plan.ts'

useSystemClock()

const [FIRST, SECOND] = [stockLine(1), stockLine(2)]
const PART = '/api/part/29/'
const PLACE = '/api/stock/location/43/'

/** An approved run of two lines and the server it writes to, whose replies `answer` may change. */
async function run(t: TestHooks, answer?: AnswerInstead, refuse?: AnswerInstead) {
  const started = await executorRun(t, { answer, refuse })
  const apply = (recoveryIds: string[] = [], changes: Partial<ApplyDependencies> = {}) =>
    executeRun({ ...started.deps, ...changes }, RUN.runId, recoveryIds)
  const recover = (line = FIRST) =>
    selectRecovery(started.client, RUN.runId, line.operationKey, RUN.actorId)
  return { ...started, apply, recover }
}
const posts = ({ method }: StockRequest) => method === 'POST'
const outcomes = ({ tables }: Awaited<ReturnType<typeof run>>) =>
  tables.executor_result!.map((row) => row.outcome)

describe('apply.service', () => {
  test('each line checks its part and place, then creates exactly what was approved', async (t) => {
    const { apply, server, tables } = await run(t)

    const settled = await apply()

    assert.strictEqual(settled.state, 'settled_complete')
    assert.deepEqual(settled.confirmedStockIds, ['7101', '7102'])
    assert.deepEqual(
      server.requests.map(({ method, url, body }) => [method, url, body]),
      [FIRST, SECOND].flatMap((line) => [
        ['GET', PART, ''],
        ['GET', PLACE, ''],
        ['POST', '/api/stock/', stockBytes(line).toString()],
      ]),
    )
    assert.isNull(tables.executor_guard![0]!.active_run)
    // The reads have results but no effect on stock.
    assert.lengthOf(tables.executor_result!, 6)
    assert.lengthOf(tables.executor_effect!, 2)
  })

  test('a run picked up part-way goes on from its first line without an item', async (t) => {
    const { apply, server, tables } = await run(t)
    journalCreate(tables, FIRST.operationKey, { id: testId('9', 1), remotePk: '7001' })

    assert.deepEqual((await apply()).confirmedStockIds, ['7001', '7101'])
    assert.lengthOf(server.writes(), 1)
  })

  test('a create is witnessed before it is sent', async (t) => {
    const { apply, witnessed, tables } = await run(t)

    await apply()

    const creates = tables.executor_intent!.filter((row) => row.kind === 'create_stock')
    assert.deepEqual(
      witnessed,
      creates.map((row, index) => ({ intentId: row.id, sent: index })),
    )
  })

  test('a create with no answer is unknown, and nothing is sent after it', async (t) => {
    const lost = await run(t, (request) => (posts(request) ? 'drop' : undefined))

    const settled = await lost.apply()

    assert.strictEqual(settled.state, 'recovery_required')
    assert.lengthOf(lost.server.writes(), 1)
    assert.strictEqual(outcomes(lost).at(-1), 'transport_loss')
    assert.strictEqual(lost.tables.executor_guard![0]!.active_run, RUN.runId)
    // Running it again asks for nothing at all.
    const before = lost.server.requests.length
    assert.strictEqual((await lost.apply()).state, 'recovery_required')
    assert.lengthOf(lost.server.requests, before)
  })

  test('an answer that differs from the approval is unknown, and keeps the item it named', async (t) => {
    const { apply } = await run(t, (request) =>
      posts(request)
        ? { status: 201, body: { pk: 7101, ...JSON.parse(request.body), quantity: '9' } }
        : undefined,
    )

    const settled = await apply()

    assert.deepInclude(settled.operations[0], { certainty: 'unknown', remotePk: '7101' })
    assert.deepEqual(settled.confirmedStockIds, [])
  })

  test('a part or place that is not there stops the run before it creates', async (t) => {
    for (const [missing, body] of [
      [PART, {}],
      [PLACE, {}],
      [PLACE, { pk: 44 }],
    ] as const) {
      const status = 'pk' in body ? 200 : 404
      const { apply, server } = await run(t, ({ url }) =>
        url === missing ? { status, body } : undefined,
      )

      assert.strictEqual((await apply()).state, 'settled_incomplete')
      assert.lengthOf(server.writes(), 0)
    }
  })

  test('a check with no answer stops the run, and leaves nothing unknown', async (t) => {
    const { apply, server, tables } = await run(t, ({ url }) => (url === PART ? 'drop' : undefined))

    assert.strictEqual((await apply()).state, 'settled_incomplete')
    assert.lengthOf(server.writes(), 0)
    assert.lengthOf(tables.executor_effect!, 0)
  })

  test('losing the claim after an intent is recorded as never sent', async (t) => {
    const lost = await run(t)
    let healthy = true

    const settled = await lost
      .apply([], {
        writer: {
          check: async () => {
            if (!healthy) {
              throw new Error('writer_connection_lost')
            }
          },
        },
        checkpoint: async (phase, kind) => {
          healthy &&= !(phase === 'intent_committed' && kind === 'create_stock')
        },
      })
      .catch((error: Error) => error.message)

    assert.strictEqual(settled, 'writer_connection_lost')
    assert.lengthOf(lost.server.writes(), 0)
    assert.deepEqual(outcomes(lost), ['response', 'response', 'proven_not_sent'])
    assert.deepInclude(lost.tables.executor_effect![0], { certainty: 'none', remote_pk: null })
  })

  test('a cancelled run starts nothing', async (t) => {
    const { apply, client, server } = await run(t)
    await cancelRun(client, RUN.runId, RUN.actorId)

    assert.strictEqual((await apply()).state, 'settled_incomplete')
    assert.lengthOf(server.requests, 0)
  })

  describe('a selected recovery', () => {
    test('resumes only its own line', async (t) => {
      const { apply, server, tables, recover } = await run(t)
      journalCreate(tables, FIRST.operationKey, { id: testId('9', 1), certainty: 'none' })
      const selected = await recover()

      const settled = await apply([selected])

      assert.deepEqual(
        settled.operations.map((line) => line.certainty),
        ['confirmed', 'none'],
      )
      assert.lengthOf(server.writes(), 1)
      const [, second] = tables.executor_intent!.filter((row) => row.kind === 'create_stock')
      assert.deepInclude(second, { attempt: 2, recovery_id: selected })
    })

    test('is spent by one use', async (t) => {
      const { apply, server, tables, recover } = await run(t, ({ url }) =>
        url === PLACE ? { status: 404, body: {} } : undefined,
      )
      const selected = await recover()
      await apply([selected])

      // The settled run gave its source up; even with it back, the selection is used.
      await expect(apply([selected])).rejects.toThrow('source_not_owned')
      tables.executor_guard![0]!.active_run = RUN.runId
      await expect(apply([selected])).rejects.toThrow('selected_recovery_required')
      assert.lengthOf(server.writes(), 0)
    })

    test('is revoked by a cancellation made after it', async (t) => {
      const { apply, client, server, recover } = await run(t)
      const selected = await recover()
      await cancelRun(client, RUN.runId, RUN.actorId)

      await apply([selected])
      assert.lengthOf(server.requests, 0)

      await apply([await recover()])
      assert.lengthOf(server.writes(), 1)
    })

    test('sends nothing once another line is unknown', async (t) => {
      const { apply, server, tables, recover } = await run(t)
      const second = await recover(SECOND)
      journalCreate(tables, FIRST.operationKey, { id: testId('9', 1), certainty: 'unknown' })

      assert.strictEqual((await apply([second])).state, 'recovery_required')
      assert.lengthOf(server.requests, 0)
    })

    test('of another run is refused', async (t) => {
      const { apply } = await run(t)

      await expect(apply([testId('9', 9)])).rejects.toThrow('recovery_scope_mismatch')
    })
  })

  test('a line already asked for is not asked again without a selection', async (t) => {
    const { apply, client, tables } = await run(t, ({ url }) =>
      url === PART ? { status: 503, body: {} } : undefined,
    )
    await apply()
    tables.executor_guard![0]!.active_run = RUN.runId

    await expect(apply()).rejects.toThrow('selected_recovery_required')
    assert.strictEqual((await snapshot(client, RUN.runId)).state, 'settled_incomplete')
  })

  describe('a media run', () => {
    const media = async (t: TestHooks) => {
      const started = await executorRun(t, { plan: MEDIA_PLAN })
      const apply = (changes: Partial<ApplyDependencies> = {}) =>
        executeRun({ ...started.deps, ...changes }, RUN.runId)
      return { ...started, apply }
    }

    test('creates its stock, then attaches the photo', async (t) => {
      const { apply, server } = await media(t)

      const settled = await apply()

      assert.strictEqual(settled.state, 'settled_complete')
      assert.deepEqual(
        server.writes().map(({ url }) => url),
        ['/api/stock/', '/api/stock/attachment/'],
      )
    })

    test('sends nothing unless every approved file can be read and sent', async (t) => {
      const { apply, deps, server } = await media(t)
      const store = (bytes: string) =>
        ({ read: async () => Buffer.from(bytes) }) as unknown as ApplyDependencies['mediaStore']
      const unable = 'media_apply_capability_unavailable'

      await expect(apply({ mediaStore: store('photos') })).rejects.toThrow(
        'approved_media_size_changed',
      )
      await expect(apply({ mediaStore: undefined })).rejects.toThrow(unable)
      const profile = { ...deps.profile, attachmentCapability: undefined }
      await expect(apply({ profile })).rejects.toThrow(unable)
      assert.lengthOf(server.requests, 0)
    })
  })

  test('a plan with a purchase order is refused before anything is sent', async (t) => {
    const { plan } = orderPlan(orderOf({ lots: [orderLot(1), orderLot(2)] }))
    const { client, deps, server, tables } = await executorRun(t, { plan })
    await retainSupportedIndex(client, RUN.runId, plan)
    await expect(executeRun(deps, RUN.runId)).rejects.toThrow('order_apply_unavailable')
    assert.isEmpty(server.requests)
    assert.isEmpty(tables.executor_supported_intent!)
  })

  test('a runner must be for the run’s own deployment', async (t) => {
    const { apply, server } = await run(t)
    const profile = ownedProfile('http://127.0.0.1:1')

    await expect(apply([], { profile })).rejects.toThrow('apply_profile_mismatch')
    await expect(apply([], { stopped: () => true })).rejects.toThrow('apply_stopping')
    assert.lengthOf(server.requests, 0)
    for (const change of [
      { targetId: testId('b', 9) },
      { contextId: testId('b', 9) },
      { kind: 'protected-read-only' as const },
      { kind: 'designated-inventree' as const },
    ]) {
      assert.throws(
        () =>
          requireRunProfile(
            { ...ownedProfile(server.origin), ...change },
            STOCK_PLAN,
            server.origin,
          ),
        'apply_profile_mismatch',
      )
    }
  })
})
