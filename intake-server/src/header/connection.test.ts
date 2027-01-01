import { systemClock } from '#/time/clock.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { connectionStatus, observationFreshness } from '#/header/connection.ts'
import { statusBinding } from '#/header/binding.service.ts'

useSystemClock()

describe('connection', () => {
  const binding = {
    actorId: '00000000-0000-4000-8000-000000000001',
    targetId: '00000000-0000-4000-8000-000000000002',
    targetContextId: '00000000-0000-4000-8000-000000000003',
  }

  test('unconfigured or unsafe target navigation never probes or exposes private input', async () => {
    let calls = 0
    for (const origin of [
      undefined,
      'https://user:secret@example.invalid/',
      'javascript:alert(1)',
      'https://example.invalid/?secret=token',
    ]) {
      const read = connectionStatus(binding, origin, async () => {
        calls += 1
        return new Response('{}')
      })
      const result = await read()
      assert.strictEqual(result.target.state, 'unconfigured')
      assert.strictEqual(result.target.navigation_url, null)
      assert(!JSON.stringify(result).includes('secret'))
    }
    assert.strictEqual(calls, 0)
  })

  test('concurrent reads coalesce, completed probes cache30 seconds and fresh failure stays unavailable', async (t) => {
    const manual = manualClock(100_000)
    useClock(t, manual.clock)
    let calls = 0
    let settle: ((value: Response) => void) | undefined
    const read = connectionStatus(binding, 'https://inventory.example.invalid/', () => {
      calls += 1
      return new Promise<Response>((resolve) => {
        settle = resolve
      })
    })
    const first = read()
    const second = read()
    assert.strictEqual(calls, 1)
    settle?.(new Response('{}', { headers: { 'content-type': 'application/json' } }))
    const result = await first
    assert.deepEqual(await second, result)
    assert.strictEqual(result.target.state, 'reachable')
    manual.advance(10_000)
    // A forward wall step past 30 s must not expire the monotonic cache.
    manual.stepWall(25_000)
    assert.deepEqual(await read(), result)
    assert.strictEqual(calls, 1)
    manual.advance(19_999)
    assert.deepEqual(await read(), result)
    assert.strictEqual(calls, 1)
    manual.advance(1)
    const failed = read()
    assert.strictEqual(calls, 2)
    settle?.(new Response('{}', { status: 503 }))
    const observed = await failed
    assert.strictEqual(observed.target.state, 'unavailable')
    assert.strictEqual(observed.target.freshness, 'fresh')
    assert.strictEqual(observed.target.observed_at, new Date(manual.clock.epochMs()).toISOString())
    // A wall clock stepping behind the observation invalidates the cache immediately.
    manual.stepWall(-1)
    const reprobed = read()
    assert.strictEqual(calls, 3)
    settle?.(new Response('{}', { headers: { 'content-type': 'application/json' } }))
    assert.strictEqual((await reprobed).target.state, 'reachable')
  })

  test('probe deadline resolves an unavailable observation without disclosing transport errors', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () => new Promise<Response>(() => {}),
    )
    const result = read()
    manual.advance(10_000)
    const observed = await result
    assert.strictEqual(observed.target.state, 'unavailable')
    assert.strictEqual(observed.target.failure_code, 'timeout')
    assert.strictEqual(observed.target.freshness, 'fresh')
  })

  test('same target with a replaced context starts its own observation and never reuses prior health', async () => {
    const old = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
    )
    assert.strictEqual((await old()).target.state, 'reachable')
    const next = connectionStatus(
      { ...binding, targetContextId: '00000000-0000-4000-8000-000000000004' },
      'https://inventory.example.invalid/',
      async () => {
        throw new Error('private-provider-token')
      },
    )
    const observed = await next()
    assert.strictEqual(observed.target.state, 'unavailable')
    assert.strictEqual(observed.target_context_id, '00000000-0000-4000-8000-000000000004')
    assert(!JSON.stringify(observed).includes('private-provider-token'))
  })

  test('freshness expires at60 seconds and a backward clock cannot preserve green', () => {
    assert.strictEqual(observationFreshness(null, 1000), 'unobserved')
    assert.strictEqual(observationFreshness(1000, 60999), 'fresh')
    assert.strictEqual(observationFreshness(1000, 61000), 'stale')
    assert.strictEqual(observationFreshness(1000, 999), 'stale')
  })

  test('successful HTTP without JSON, denied API and redirects never become reachable', async () => {
    for (const [status, contentType, failure] of [
      [200, 'text/html', 'unexpected_response'],
      [500, 'application/json', 'http_error'],
      [302, 'application/json', 'redirect_refused'],
    ] as const) {
      const read = connectionStatus(
        binding,
        'https://inventory.example.invalid/',
        async () => new Response('{}', { status, headers: { 'content-type': contentType } }),
      )
      const observed = await read()
      assert.strictEqual(observed.target.state, 'unavailable')
      assert.strictEqual(observed.target.failure_code, failure)
    }
  })

  test('actual default HTTP transport retains JSON content type for a healthy owned probe', async () => {
    const { createServer } = await import('node:http')
    const { inventoryTransport } = await import('#/inventory/transport.ts')
    let calls = 0
    const endpoint = createServer((request, response) => {
      calls += 1
      assert.strictEqual(request.method, 'GET')
      assert.strictEqual(request.url, '/api/part/?limit=1')
      assert.strictEqual(request.headers.authorization, 'Token fake-probe-only')
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.setHeader('x-private-test-header', 'private-target-detail')
      response.end('{"results":[]}')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}/`
    const target = { targetId: binding.targetId, contextId: binding.targetContextId }
    const adapter = inventoryTransport({
      ...target,
      kind: 'protected-read-only',
      origin,
      protectedOrigins: [origin],
      credential: 'fake-probe-only',
    })
    try {
      const read = connectionStatus(binding, origin, () => adapter.probe(target))
      const observed = await read()
      assert.strictEqual(observed.target.state, 'reachable')
      assert.strictEqual(observed.target.failure_code, null)
      assert.strictEqual(calls, 1)
      assert(!JSON.stringify(observed).includes('private-target-detail'))
      assert(!JSON.stringify(observed).includes('fake-probe-only'))
    } finally {
      await new Promise<void>((resolve, reject) =>
        endpoint.close((error) => (error ? reject(error) : resolve())),
      )
    }
  })

  test('the connection names the owned test target, and anything else as configured', async () => {
    const healthy = async () =>
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    const owned = await connectionStatus(
      { ...binding, targetKind: 'owned_test' },
      'http://127.0.0.1:4999/',
      healthy,
    )()
    const configured = await connectionStatus(binding, 'https://inventory.example.test/', healthy)()
    const unconfigured = await connectionStatus(
      { ...binding, targetKind: 'owned_test' },
      undefined,
    )()

    assert.strictEqual(owned.target.kind, 'owned_test')
    assert.strictEqual(configured.target.kind, 'configured')
    assert.strictEqual(unconfigured.target.kind, 'owned_test')
  })

  test('a reachable target carries its InvenTree version, read once with the probe', async (t) => {
    const manual = manualClock(100_000)
    useClock(t, manual.clock)
    let versions = 0
    const healthy = async () =>
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    const version = async () => {
      versions += 1
      return new Response(
        JSON.stringify({ server: 'InvenTree', version: '0.17.10', apiVersion: 300 }),
        {
          headers: { 'content-type': 'application/json' },
        },
      )
    }
    const read = connectionStatus(binding, 'https://inventory.example.invalid/', healthy, version)
    assert.strictEqual((await read()).target.version, '0.17.10')
    manual.advance(29_999)
    assert.strictEqual((await read()).target.version, '0.17.10')
    assert.strictEqual(versions, 1)
  })

  test('an unreadable version is null and never makes a reachable target unavailable', async () => {
    const healthy = async () =>
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    const json =
      (body: unknown, status = 200) =>
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
    for (const version of [
      json({ version: 17 }),
      json({ version: '' }),
      json({ version: 'v'.repeat(65) }),
      json({ version: 'bad\u0000value' }),
      json({}),
      json([1]),
      json({ version: '0.17.10' }, 500),
      async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
      async () =>
        new Response('x'.repeat(20000), { headers: { 'content-type': 'application/json' } }),
      async () => {
        throw new Error('private transport detail')
      },
    ]) {
      const observed = await connectionStatus(
        binding,
        'https://inventory.example.invalid/',
        healthy,
        version,
      )()
      assert.strictEqual(observed.target.state, 'reachable')
      assert.strictEqual(observed.target.version, null)
      assert(!JSON.stringify(observed).includes('private transport detail'))
    }
  })

  test('an unavailable target reports no version, and a hung version read ends at the deadline', async (t) => {
    const failed = await connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => new Response('{}', { status: 503 }),
      async () =>
        new Response('{"version":"0.17.10"}', { headers: { 'content-type': 'application/json' } }),
    )()
    assert.strictEqual(failed.target.state, 'unavailable')
    assert.strictEqual(failed.target.version, null)

    const manual = manualClock()
    useClock(t, manual.clock)
    const pending = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
      () => new Promise<Response>(() => {}),
    )()
    await Promise.resolve()
    manual.advance(10_000)
    const observed = await pending
    assert.strictEqual(observed.target.state, 'reachable')
    assert.strictEqual(observed.target.version, null)
  })

  test('the scoped status keeps the target kind, so the owned mock is labelled as the test target', async () => {
    for (const targetKind of ['owned_test', 'configured'] as const) {
      const config = { ...binding, targetKind, credentialRef: 'not-part-of-scope' }
      const scoped = statusBinding(config)
      assert.deepEqual(scoped, { ...binding, targetKind, applyTarget: undefined })
      const read = connectionStatus(scoped, undefined)
      assert.strictEqual((await read()).target.kind, targetKind)
    }
  })

  test('every connection state says where approvals write, with the designation label and writer', async () => {
    const healthy = async () =>
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    const cases = [
      [
        {
          writes: 'owned_test',
          label: null,
          writer: null,
          stockDetails: true,
          purchaseOrders: true,
        },
        'owned_test',
      ],
      [
        {
          writes: 'local_inventree',
          label: 'Local development InvenTree',
          writer: 'intake-writer',
          stockDetails: false,
          purchaseOrders: false,
        },
        'configured',
      ],
      [
        {
          writes: 'designated_server',
          label: 'Workshop InvenTree',
          writer: 'intake-writer',
          stockDetails: true,
          purchaseOrders: false,
        },
        'configured',
      ],
      [
        { writes: 'none', label: null, writer: null, stockDetails: false, purchaseOrders: false },
        'configured',
      ],
    ] as const
    for (const [applyTarget, targetKind] of cases) {
      const scoped = statusBinding({ ...binding, targetKind, applyTarget })
      const expected = {
        writes: applyTarget.writes,
        write_label: applyTarget.label,
        writer_username: applyTarget.writer,
        stock_details: applyTarget.stockDetails,
        purchase_orders: applyTarget.purchaseOrders,
      }
      const reads = [
        connectionStatus(scoped, undefined),
        connectionStatus(scoped, 'https://inventory.example.test/', healthy),
      ]
      for (const read of reads) {
        const { target } = await read()
        assert.strictEqual(target.kind, targetKind)
        assert.deepEqual(
          {
            writes: target.writes,
            write_label: target.write_label,
            writer_username: target.writer_username,
            stock_details: target.stock_details,
            purchase_orders: target.purchase_orders,
          },
          expected,
        )
      }
      const unobserved = connectionStatus(scoped, 'https://inventory.example.test/', healthy)
      assert.strictEqual(unobserved.latest().target.writes, applyTarget.writes)
    }
  })

  test('a forced check skips the cache, reuses one in flight and is held to one per 5 seconds', async (t) => {
    let clock = 100000
    useClock(t, { ...systemClock, epochMs: () => clock, now: () => clock })
    let calls = 0
    let settle: ((value: Response) => void) | undefined
    const healthy = () => new Response('{}', { headers: { 'content-type': 'application/json' } })
    const status = connectionStatus(binding, 'https://inventory.example.invalid/', () => {
      calls += 1
      return new Promise<Response>((resolve) => {
        settle = resolve
      })
    })
    // A background read completes; a forced check right after it still probes.
    const background = status()
    settle?.(healthy())
    await background
    clock += 1000
    const forced = status.check()
    const again = status.check()
    assert.strictEqual(calls, 2, 'the second click reuses the check in flight')
    settle?.(new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }))
    const checked = await forced
    assert.deepEqual(await again, checked)
    assert.strictEqual(checked.target.failure_code, 'unauthorized')
    assert.strictEqual(checked.target.observed_at, new Date(clock).toISOString())
    // The background read sees the forced result without probing.
    assert.deepEqual(await status(), checked)
    clock += 2000
    assert.deepEqual(await status.check(), checked, 'inside the window: the latest result')
    assert.strictEqual(calls, 2)
    clock += 3000
    const later = status.check()
    assert.strictEqual(calls, 3)
    settle?.(healthy())
    assert.strictEqual((await later).target.state, 'reachable')
  })

  test('a refused token is told apart from other failures', async () => {
    for (const [status, failure] of [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [500, 'http_error'],
    ] as const) {
      const read = connectionStatus(
        binding,
        'https://inventory.example.invalid/',
        async () => new Response('{}', { status, headers: { 'content-type': 'application/json' } }),
      )
      assert.strictEqual((await read.check()).target.failure_code, failure)
    }
  })

  test('the forced-check window runs from when a slow check finished', async (t) => {
    let clock = 100000
    useClock(t, { ...systemClock, epochMs: () => clock, now: () => clock })
    let calls = 0
    let settle: ((value: Response) => void) | undefined
    const status = connectionStatus(binding, 'https://inventory.example.invalid/', () => {
      calls += 1
      return new Promise<Response>((resolve) => {
        settle = resolve
      })
    })
    const slow = status.check()
    clock += 4000
    settle?.(new Response('{}', { headers: { 'content-type': 'application/json' } }))
    await slow
    clock += 2000
    await status.check()
    assert.strictEqual(calls, 1, 'two seconds after it finished, no new probe')
  })

  test('a valid protected health response after nine seconds establishes reachability', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () =>
        new Promise<Response>((resolve) => {
          manual.clock.after(9000, () => resolve(Response.json({})))
        }),
    )
    const pending = read()
    manual.advance(9000)
    assert.strictEqual((await pending).target.state, 'reachable')
  })

  test('only the active credential health reads receive the extended transport deadline', async (t) => {
    const { inventoryTransport } = await import('#/inventory/transport.ts')
    const manual = manualClock()
    useClock(t, manual.clock)
    const milliseconds: number[] = []
    const target = { targetId: binding.targetId, contextId: binding.targetContextId }
    const adapter = inventoryTransport(
      {
        ...target,
        kind: 'protected-read-only',
        origin: 'https://inventory.example.invalid',
        protectedOrigins: ['https://inventory.example.invalid'],
        credential: 'synthetic',
      },
      async () => {
        const pending = manual.pendingTimers()
        assert.strictEqual(pending.length, 1)
        milliseconds.push(pending[0].at - manual.clock.now())
        return Response.json({})
      },
    )
    await (await adapter.probe(target)).text()
    await (await adapter.serverVersion(target)).text()
    await (await adapter.verifyCandidate(target)).text()
    await (await adapter.read(target, { kind: 'get_part', pk: '1' })).text()
    assert.deepEqual(milliseconds, [10_000, 10_000, 5000, 5000])
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('successful root contact keeps the protected read failure cause', async () => {
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => {
        throw new DOMException('slow protected read', 'TimeoutError')
      },
      async () => Response.json({}),
    )
    const observed = await read()
    assert.strictEqual(observed.target.root_responded, true)
    assert.strictEqual(observed.target.failure_code, 'timeout')
  })

  test('an error page, redirect or malformed API root cannot establish InvenTree contact', async () => {
    for (const root of [
      new Response('bad gateway', { status: 502 }),
      Response.json({}, { status: 404 }),
      Response.redirect('https://inventory.example.invalid/login'),
      new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
      new Response('<html>login</html>', { headers: { 'content-type': 'application/json' } }),
      Response.json([]),
    ]) {
      const read = connectionStatus(
        binding,
        'https://inventory.example.invalid',
        async () => {
          throw new DOMException('slow protected read', 'TimeoutError')
        },
        async () => root,
      )
      const { target } = await read()
      assert.strictEqual(target.root_responded, false)
      assert.strictEqual(target.failure_code, 'timeout')
    }
  })
})
