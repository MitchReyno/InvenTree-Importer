import { assert, describe, expect, test, type TestContext } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { CaptureError } from '#/capture/model.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  requireHeaderContext,
  scopedConnectionStatus,
  statusBinding,
  targetHealthReport,
} from './binding.service.ts'

const CONTEXT = '33333333-3333-4333-8333-333333333333'
const OTHER_CONTEXT = '44444444-4444-4444-8444-444444444444'
const binding = {
  actorId: '11111111-1111-4111-8111-111111111111',
  targetId: '22222222-2222-4222-8222-222222222222',
  targetContextId: CONTEXT,
}
const ORIGIN = 'http://127.0.0.1:9'

const healthy = () =>
  new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })

/** Lets every promise the last step settled run its continuations. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A scoped status over a target row the test can move, with each poll's report kept. */
function scoped(t: TestContext, answer: () => Response | Promise<Response> = healthy) {
  const manual = manualClock()
  useClock(t, manual.clock)
  const state = { context: CONTEXT as string | null, failure: undefined as Error | undefined }
  const { pool } = fakePool([
    {
      match: 'from "target"',
      reply: () => {
        if (state.failure) {
          throw state.failure
        }
        return state.context === null ? [] : [[state.context]]
      },
    },
  ])
  let probes = 0
  const reports: { outcome: string; elapsedMs: number; scopeError: unknown }[] = []
  const status = scopedConnectionStatus(
    pool,
    binding,
    ORIGIN,
    async () => {
      probes += 1
      return answer()
    },
    undefined,
    undefined,
    (outcome, elapsedMs, scopeError) => reports.push({ outcome, elapsedMs, scopeError }),
  )
  t.onTestFinished(() => status.stop())
  return { manual, state, status, reports, probes: () => probes }
}

describe('binding.service', () => {
  test('a target on another context, or gone, is a 409', async () => {
    for (const rows of [[[OTHER_CONTEXT]], [[null]], []]) {
      const { pool } = fakePool([{ match: 'from "target"', reply: () => rows }])
      const refused = await requireHeaderContext(pool, binding).catch((error: unknown) => error)

      assert.instanceOf(refused, CaptureError)
      assert.strictEqual(refused.code, 'target_context_changed')
      assert.strictEqual(refused.statusCode, 409)
    }
    const { pool } = fakePool([{ match: 'from "target"', reply: () => [[CONTEXT]] }])
    await requireHeaderContext(pool, binding)
  })

  test('the status scope takes only what the status reports from a wider configuration', () => {
    const wider = { ...binding, targetKind: 'owned_test' as const, apiKey: 'never' }

    assert.deepEqual(statusBinding(wider), {
      ...binding,
      targetKind: 'owned_test',
      applyTarget: undefined,
    })
  })

  test('a poll starts at once, and a healthy target is polled again after 30 seconds', async (t) => {
    const { manual, status, reports, probes } = scoped(t)
    status.start()
    manual.advance(0)
    await settle()

    assert.deepEqual(reports, [{ outcome: 'reachable', elapsedMs: 0, scopeError: undefined }])
    assert.deepEqual(manual.pendingTimers(), [{ at: 30_000, unref: true }])
    manual.advance(29_999)
    await settle()
    assert.strictEqual(probes(), 1)
    manual.advance(1)
    await settle()
    assert.strictEqual(probes(), 2)
  })

  test('an unreachable target is polled again within five seconds; a refused token waits', async (t) => {
    const down = scoped(t, () => new Response('', { status: 502 }))
    down.status.start()
    down.manual.advance(0)
    await settle()
    assert.strictEqual(down.reports[0]!.outcome, 'http_error')
    assert.isAtLeast(down.manual.nextAt()!, 4000)
    assert.isBelow(down.manual.nextAt()!, 4500)

    const refused = scoped(t, () => new Response('', { status: 401 }))
    refused.status.start()
    refused.manual.advance(0)
    await settle()
    assert.strictEqual(refused.reports[0]!.outcome, 'unauthorized')
    assert.strictEqual(refused.manual.nextAt(), 30_000)
  })

  test('a failed scope read is reported as such, sends no probe and polls again', async (t) => {
    const { manual, state, status, reports, probes } = scoped(t)
    state.failure = new Error('database down')
    status.start()
    manual.advance(0)
    await settle()

    assert.deepEqual(reports, [
      { outcome: 'scope_unavailable', elapsedMs: 0, scopeError: state.failure },
    ])
    assert.strictEqual(probes(), 0)
    state.failure = undefined
    manual.advance(4500)
    await settle()
    assert.strictEqual(reports[1]!.outcome, 'reachable')
  })

  test('a read never probes, and one in flight is shared', async (t) => {
    const { status, probes } = scoped(t)
    const [first, second] = [status(), status()]

    assert.strictEqual(first, second)
    assert.strictEqual((await first).target.freshness, 'unobserved')
    assert.notStrictEqual(status(), first)
    assert.strictEqual(probes(), 0)
  })

  test('a context that moves while the target is asked refuses the answer', async (t) => {
    const harness = scoped(t, () => {
      harness.state.context = OTHER_CONTEXT
      return healthy()
    })

    await expect(harness.status.check()).rejects.toMatchObject({ code: 'target_context_changed' })
    assert.strictEqual(harness.probes(), 1)
  })

  test('a reset during a check drops the old answer and asks again with the new token', async (t) => {
    const harness = scoped(t, () => {
      if (harness.probes() === 1) {
        harness.status.reset()
        return new Response('', { status: 401 })
      }
      return healthy()
    })
    const result = await harness.status.check()

    assert.strictEqual(harness.probes(), 2)
    assert.strictEqual(result.target.state, 'reachable')
    assert.isNull(result.target.failure_code)
  })

  test('a manual check moves the next poll, and a check answered from cache does not', async (t) => {
    const { manual, status, probes } = scoped(t)
    status.start()
    manual.advance(0)
    await settle()
    manual.advance(20_000)
    await status.check()
    assert.strictEqual(probes(), 2)
    assert.strictEqual(manual.nextAt(), 50_000)
    manual.advance(1000)
    await status.check()

    assert.strictEqual(probes(), 2)
    assert.strictEqual(manual.nextAt(), 50_000)
  })

  test('stopping cancels the next poll, and a poll under way reports nothing', async (t) => {
    let release: (response: Response) => void = () => undefined
    const { manual, status, reports } = scoped(
      t,
      () => new Promise<Response>((resolve) => (release = resolve)),
    )
    status.start()
    manual.advance(0)
    await settle()
    status.stop()
    release(healthy())
    await settle()

    assert.deepEqual(reports, [])
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('without an origin nothing is ever polled', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { pool } = fakePool([{ match: 'from "target"', reply: () => [[CONTEXT]] }])
    const status = scopedConnectionStatus(pool, binding, undefined, async () => healthy())
    status.start()

    assert.deepEqual(manual.pendingTimers(), [])
    assert.strictEqual((await status()).target.state, 'unconfigured')
  })

  test('each poll logs its outcome, and scope failures log once per run', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    const report = targetHealthReport()
    report('scope_unavailable', 3, new Error('down'))
    report('scope_unavailable', 4, new Error('down'))
    report('reachable', 5)

    assert.deepEqual(
      captured.records.map(({ event, outcome }) => [event, outcome]),
      [
        ['target_health_scope_failed', undefined],
        ['target_health', 'scope_unavailable'],
        ['target_health', 'scope_unavailable'],
        ['target_health_scope_recovered', undefined],
        ['target_health', 'reachable'],
      ],
    )
  })
})
