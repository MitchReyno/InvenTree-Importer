import { systemClock } from '#/time/clock.ts'
import { test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { connectionStatus, observationFreshness } from '#/header/connection.ts'
import { statusBinding } from '#/header/binding.ts'
import { describe } from 'node:test'

describe('connection-status', () => {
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
      const read = connectionStatus(
        binding,
        origin,
        async () => {
          calls += 1
          return new Response('{}')
        },
        undefined,
        undefined,
        systemClock,
      )
      const result = await read()
      assert.equal(result.target.state, 'unconfigured')
      assert.equal(result.target.navigation_url, null)
      assert(!JSON.stringify(result).includes('secret'))
    }
    assert.equal(calls, 0)
  })

  test('concurrent reads coalesce, completed probes cache30 seconds and fresh failure stays unavailable', async () => {
    let clock = 100000
    let calls = 0
    let settle: ((value: Response) => void) | undefined
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () => {
        calls += 1
        return new Promise<Response>((resolve) => {
          settle = resolve
        })
      },
      undefined,
      undefined,
      { epochMs: () => clock, now: () => systemClock.now() },
    )
    const first = read()
    const second = read()
    assert.equal(calls, 1)
    settle?.(new Response('{}', { headers: { 'content-type': 'application/json' } }))
    const result = await first
    assert.deepEqual(await second, result)
    assert.equal(result.target.state, 'reachable')
    clock += 29999
    assert.deepEqual(await read(), result)
    assert.equal(calls, 1)
    clock += 1
    const failed = read()
    assert.equal(calls, 2)
    settle?.(new Response('{}', { status: 503 }))
    const observed = await failed
    assert.equal(observed.target.state, 'unavailable')
    assert.equal(observed.target.freshness, 'fresh')
    assert.equal(observed.target.observed_at, new Date(clock).toISOString())
  })

  test('probe deadline resolves an unavailable observation without disclosing transport errors', async (t) => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () => new Promise<Response>(() => {}),
      undefined,
      undefined,
      systemClock,
    )
    const result = read()
    vi.advanceTimersByTime(10000)
    const observed = await result
    assert.equal(observed.target.state, 'unavailable')
    assert.equal(observed.target.failure_code, 'timeout')
    assert.equal(observed.target.freshness, 'fresh')
  })

  test('same target with a replaced context starts its own observation and never reuses prior health', async () => {
    const old = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
      undefined,
      undefined,
      systemClock,
    )
    assert.equal((await old()).target.state, 'reachable')
    const next = connectionStatus(
      { ...binding, targetContextId: '00000000-0000-4000-8000-000000000004' },
      'https://inventory.example.invalid/',
      async () => {
        throw new Error('private-provider-token')
      },
      undefined,
      undefined,
      systemClock,
    )
    const observed = await next()
    assert.equal(observed.target.state, 'unavailable')
    assert.equal(observed.target_context_id, '00000000-0000-4000-8000-000000000004')
    assert(!JSON.stringify(observed).includes('private-provider-token'))
  })

  test('freshness expires at60 seconds and a backward clock cannot preserve green', () => {
    assert.equal(observationFreshness(null, 1000), 'unobserved')
    assert.equal(observationFreshness(1000, 60999), 'fresh')
    assert.equal(observationFreshness(1000, 61000), 'stale')
    assert.equal(observationFreshness(1000, 999), 'stale')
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
        undefined,
        undefined,
        systemClock,
      )
      const observed = await read()
      assert.equal(observed.target.state, 'unavailable')
      assert.equal(observed.target.failure_code, failure)
    }
  })

  test('actual default HTTP transport retains JSON content type for a healthy owned probe', async () => {
    const { createServer } = await import('node:http')
    const { inventoryTransport } = await import('#/inventory/transport.ts')
    let calls = 0
    const endpoint = createServer((request, response) => {
      calls += 1
      assert.equal(request.method, 'GET')
      assert.equal(request.url, '/api/part/?limit=1')
      assert.equal(request.headers.authorization, 'Token fake-probe-only')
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
      const read = connectionStatus(
        binding,
        origin,
        () => adapter.probe(target),
        undefined,
        undefined,
        systemClock,
      )
      const observed = await read()
      assert.equal(observed.target.state, 'reachable')
      assert.equal(observed.target.failure_code, null)
      assert.equal(calls, 1)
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
      undefined,
      undefined,
      systemClock,
    )()
    const configured = await connectionStatus(
      binding,
      'https://inventory.example.test/',
      healthy,
      undefined,
      undefined,
      systemClock,
    )()
    const unconfigured = await connectionStatus(
      { ...binding, targetKind: 'owned_test' },
      undefined,
      undefined,
      undefined,
      undefined,
      systemClock,
    )()

    assert.equal(owned.target.kind, 'owned_test')
    assert.equal(configured.target.kind, 'configured')
    assert.equal(unconfigured.target.kind, 'owned_test')
  })

  test('a reachable target carries its InvenTree version, read once with the probe', async () => {
    let clock = 100000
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
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      healthy,
      version,
      undefined,
      { epochMs: () => clock, now: () => systemClock.now() },
    )
    assert.equal((await read()).target.version, '0.17.10')
    clock += 29999
    assert.equal((await read()).target.version, '0.17.10')
    assert.equal(versions, 1)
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
        undefined,
        systemClock,
      )()
      assert.equal(observed.target.state, 'reachable')
      assert.equal(observed.target.version, null)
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
      undefined,
      systemClock,
    )()
    assert.equal(failed.target.state, 'unavailable')
    assert.equal(failed.target.version, null)

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const pending = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
      () => new Promise<Response>(() => {}),
      undefined,
      systemClock,
    )()
    await Promise.resolve()
    vi.advanceTimersByTime(10000)
    const observed = await pending
    assert.equal(observed.target.state, 'reachable')
    assert.equal(observed.target.version, null)
  })

  test('the scoped status keeps the target kind, so the owned mock is labelled as the test target', async () => {
    for (const targetKind of ['owned_test', 'configured'] as const) {
      const config = { ...binding, targetKind, credentialRef: 'not-part-of-scope' }
      const scoped = statusBinding(config)
      assert.deepEqual(scoped, { ...binding, targetKind, applyTarget: undefined })
      const read = connectionStatus(scoped, undefined, undefined, undefined, undefined, systemClock)
      assert.equal((await read()).target.kind, targetKind)
    }
  })

  test('every connection state says where approvals write, with the designation label and writer', async () => {
    const healthy = async () =>
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    const cases = [
      [{ writes: 'owned_test', label: null, writer: null }, 'owned_test'],
      [
        {
          writes: 'local_inventree',
          label: 'Local development InvenTree',
          writer: 'intake-writer',
        },
        'configured',
      ],
      [
        { writes: 'designated_server', label: 'Workshop InvenTree', writer: 'intake-writer' },
        'configured',
      ],
      [{ writes: 'none', label: null, writer: null }, 'configured'],
    ] as const
    for (const [applyTarget, targetKind] of cases) {
      const scoped = statusBinding({ ...binding, targetKind, applyTarget })
      const expected = {
        writes: applyTarget.writes,
        write_label: applyTarget.label,
        writer_username: applyTarget.writer,
      }
      const reads = [
        connectionStatus(scoped, undefined, undefined, undefined, undefined, systemClock),
        connectionStatus(
          scoped,
          'https://inventory.example.test/',
          healthy,
          undefined,
          undefined,
          systemClock,
        ),
      ]
      for (const read of reads) {
        const { target } = await read()
        assert.equal(target.kind, targetKind)
        assert.deepEqual(
          {
            writes: target.writes,
            write_label: target.write_label,
            writer_username: target.writer_username,
          },
          expected,
        )
      }
      const unobserved = connectionStatus(
        scoped,
        'https://inventory.example.test/',
        healthy,
        undefined,
        undefined,
        systemClock,
      )
      assert.equal(unobserved.latest().target.writes, applyTarget.writes)
    }
  })

  test('a forced check skips the cache, reuses one in flight and is held to one per 5 seconds', async () => {
    let clock = 100000
    let calls = 0
    let settle: ((value: Response) => void) | undefined
    const healthy = () => new Response('{}', { headers: { 'content-type': 'application/json' } })
    const status = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () => {
        calls += 1
        return new Promise<Response>((resolve) => {
          settle = resolve
        })
      },
      undefined,
      undefined,
      { epochMs: () => clock, now: () => clock },
    )
    // A background read completes; a forced check right after it still probes.
    const background = status()
    settle?.(healthy())
    await background
    clock += 1000
    const forced = status.check()
    const again = status.check()
    assert.equal(calls, 2, 'the second click reuses the check in flight')
    settle?.(new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }))
    const checked = await forced
    assert.deepEqual(await again, checked)
    assert.equal(checked.target.failure_code, 'unauthorized')
    assert.equal(checked.target.observed_at, new Date(clock).toISOString())
    // The background read sees the forced result without probing.
    assert.deepEqual(await status(), checked)
    clock += 2000
    assert.deepEqual(await status.check(), checked, 'inside the window: the latest result')
    assert.equal(calls, 2)
    clock += 3000
    const later = status.check()
    assert.equal(calls, 3)
    settle?.(healthy())
    assert.equal((await later).target.state, 'reachable')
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
        undefined,
        undefined,
        systemClock,
      )
      assert.equal((await read.check()).target.failure_code, failure)
    }
  })

  test('the forced-check window runs from when a slow check finished', async () => {
    let clock = 100000
    let calls = 0
    let settle: ((value: Response) => void) | undefined
    const status = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () => {
        calls += 1
        return new Promise<Response>((resolve) => {
          settle = resolve
        })
      },
      undefined,
      undefined,
      { epochMs: () => clock, now: () => clock },
    )
    const slow = status.check()
    clock += 4000
    settle?.(new Response('{}', { headers: { 'content-type': 'application/json' } }))
    await slow
    clock += 2000
    await status.check()
    assert.equal(calls, 1, 'two seconds after it finished, no new probe')
  })

  test('a valid protected health response after nine seconds establishes reachability', async (t) => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(Response.json({})), 9000)
        }),
      undefined,
      undefined,
      systemClock,
    )
    const pending = read()
    vi.advanceTimersByTime(9000)
    assert.equal((await pending).target.state, 'reachable')
  })

  test('only the active credential health reads receive the extended transport deadline', async (t) => {
    const { inventoryTransport } = await import('#/inventory/transport.ts')
    const milliseconds: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((delay: number) => {
      milliseconds.push(delay)
      return new AbortController().signal
    })
    const target = { targetId: binding.targetId, contextId: binding.targetContextId }
    const adapter = inventoryTransport(
      {
        ...target,
        kind: 'protected-read-only',
        origin: 'https://inventory.example.invalid',
        protectedOrigins: ['https://inventory.example.invalid'],
        credential: 'synthetic',
      },
      async () => Response.json({}),
    )
    await adapter.probe(target)
    await adapter.serverVersion(target)
    await adapter.verifyCandidate(target)
    await adapter.read(target, { kind: 'get_part', pk: '1' })
    assert.deepEqual(milliseconds, [10_000, 10_000, 5000, 5000])
  })

  test('successful root contact keeps the protected read failure cause', async () => {
    const read = connectionStatus(
      binding,
      'https://inventory.example.invalid/',
      async () => {
        throw new DOMException('slow protected read', 'TimeoutError')
      },
      async () => Response.json({}),
      undefined,
      systemClock,
    )
    const observed = await read()
    assert.equal(observed.target.root_responded, true)
    assert.equal(observed.target.failure_code, 'timeout')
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
        undefined,
        systemClock,
      )
      const { target } = await read()
      assert.equal(target.root_responded, false)
      assert.equal(target.failure_code, 'timeout')
    }
  })
})
