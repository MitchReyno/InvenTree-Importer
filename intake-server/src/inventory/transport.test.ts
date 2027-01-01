import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, afterAll, beforeAll, test, describe } from 'vitest'
import { createServer } from 'node:http'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'

useSystemClock()

describe('transport', () => {
  describe('protected loopback spellings deny before transport across ports; nearby non-loopbacks remain distinct', () => {
    let transportCalls = 0,
      requests = 0
    const endpoint = createServer((_req, res) => {
      requests++
      res.end('{}')
    })
    const binding = { targetId: 'alias-fixture-target', contextId: 'alias-fixture-context' }
    const observedSend: typeof fetch = async (url, init) => {
      transportCalls++
      return fetch(url, init)
    }
    // One listener for every case here, bound before the first and closed after the last.
    let boundPort = 0
    let otherPort = 0
    let base: TargetProfile

    beforeAll(async () => {
      await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
      const address = endpoint.address()
      assert(address && typeof address !== 'string')
      boundPort = address.port
      otherPort = boundPort === 65535 ? 65534 : boundPort + 1
      base = {
        ...binding,
        kind: 'owned-disposable',
        origin: `http://127.0.0.1:${boundPort}`,
        protectedOrigins: [],
        credential: 'fake-alias-only',
        effectsCapability: 'owned-fake-effects/4',
      }
    })

    afterAll(async () => {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    })

    for (const hostname of [
      'localhost.',
      'LOCALHOST.',
      '[::ffff:127.0.0.1]',
      '[::ffff:7f00:1]',
      '[0:0:0:0:0:ffff:7F00:0001]',
      '[::ffff:127.255.255.255]',
      '127.0.0.2',
      '127.255.255.255',
      '127.1',
      '[::1]',
    ]) {
      for (const role of ['bound port', 'different port'] as const)
        test(`${hostname} protected ${role}`, async () => {
          const port = role === 'bound port' ? boundPort : otherPort
          transportCalls = 0
          requests = 0
          const transport = inventoryTransport(
            { ...base, protectedOrigins: [`http://${hostname}:${port}`] },
            observedSend,
          )
          let refused = false
          try {
            await (
              await transport.sendSupported(binding, 'create_stock', '{"quantity":"3.125"}')
            ).text()
          } catch (error) {
            assert.match(String(error), /mutation_target_refused/)
            refused = true
          }
          assert.deepEqual(
            { refused, transportCalls, requests },
            { refused: true, transportCalls: 0, requests: 0 },
          )
        })
    }
    for (const hostname of [
      '126.255.255.255',
      '128.0.0.1',
      '[::ffff:126.255.255.255]',
      '[::ffff:128.0.0.1]',
      'localhost.invalid',
    ]) {
      test(`${hostname} is not a protected loopback alias`, async () => {
        transportCalls = 0
        requests = 0
        const transport = inventoryTransport(
          { ...base, protectedOrigins: [`http://${hostname}:${otherPort}`] },
          observedSend,
        )
        const response = await transport.sendSupported(
          binding,
          'create_stock',
          '{"quantity":"3.125"}',
        )
        assert.strictEqual(response.status, 200)
        await response.text()
        assert.deepEqual({ transportCalls, requests }, { transportCalls: 1, requests: 1 })
      })
    }
    for (const hostname of ['localhost.', '[::1]', '[::ffff:127.0.0.1]', '127.0.0.2']) {
      test(`${hostname} does not become an allowed writable destination`, async () => {
        transportCalls = 0
        requests = 0
        const transport = inventoryTransport(
          {
            ...base,
            origin: `http://${hostname}:${boundPort}`,
            protectedOrigins: ['https://protected.invalid'],
          },
          observedSend,
        )
        await expect(transport.sendSupported(binding, 'create_stock', '{}')).rejects.toThrow(
          /mutation_target_refused/,
        )
        assert.deepEqual({ transportCalls, requests }, { transportCalls: 0, requests: 0 })
      })
    }
  })

  test('protected aliases, external/DNS writes, mismatched binding and semantic non-read fail before transport', async () => {
    let requests = 0,
      transportCalls = 0
    const observations: { method: string | undefined; path: string | undefined }[] = []
    const endpoint = createServer((req, res) => {
      requests++
      observations.push({ method: req.method, path: req.url })
      res.end('{}')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const local = `http://127.0.0.1:${address.port}`
    const binding = { targetId: 'fixture-target', contextId: 'fixture-context' }
    const base: TargetProfile = {
      ...binding,
      kind: 'protected-read-only',
      origin: local,
      protectedOrigins: [local],
      credential: 'fake-only',
      effectsCapability: 'owned-fake-effects/4',
    }
    const observedSend: typeof fetch = async (url, init) => {
      transportCalls++
      return fetch(url, init)
    }
    try {
      for (const overrides of [
        {},
        { kind: 'owned-disposable', protectedOrigins: [`http://localhost:${address.port}`] },
        { kind: 'owned-disposable', origin: 'http://localhost:4321' },
        { kind: 'owned-disposable', origin: 'https://inventory.invalid' },
        { kind: 'owned-disposable', protectedOrigins: [] },
      ]) {
        const transport = inventoryTransport(
          { ...base, ...overrides } as TargetProfile,
          observedSend,
        )
        await expect(transport.sendSupported(binding, 'create_stock', '{}')).rejects.toThrow(
          /mutation_target_refused/,
        )
      }
      const transport = inventoryTransport(base, observedSend)
      await expect(
        transport.read({ ...binding, contextId: 'other' }, { kind: 'get_part', pk: '1' }),
      ).rejects.toThrow(/binding_mismatch/)
      await expect(
        transport.read(binding, { kind: 'delete_part', pk: '1' } as never),
      ).rejects.toThrow(/read_operation_refused/)
      await expect(transport.read(binding, { kind: 'get_part', pk: '../delete' })).rejects.toThrow(
        /read_operation_refused/,
      )
      assert.strictEqual(requests, 0)
      assert.strictEqual(transportCalls, 0)
      const response = await transport.read(binding, { kind: 'get_part', pk: '1' })
      await response.text()
      assert.strictEqual(requests, 1)
      await (await transport.read(binding, { kind: 'get_location', pk: '19' })).text()
      assert.deepEqual(observations, [
        { method: 'GET', path: '/api/part/1/' },
        { method: 'GET', path: '/api/stock/location/19/' },
      ])
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  })
  test('owned disposable writes exactly once; redirects never reach protected controlled sink', async () => {
    let sinkCount = 0,
      initialCount = 0
    const observed: { method: string | undefined; path: string | undefined; body: string }[] = []
    const sink = createServer((_req, res) => {
      sinkCount++
      res.end('{}')
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve))
    const sinkAddress = sink.address()
    assert(sinkAddress && typeof sinkAddress !== 'string')
    let redirect = false
    const endpoint = createServer(async (req, res) => {
      initialCount++
      let body = ''
      for await (const chunk of req) body += String(chunk)
      observed.push({ method: req.method, path: req.url, body })
      if (redirect) {
        res.writeHead(307, { location: `http://127.0.0.1:${sinkAddress.port}` })
        res.end()
      } else res.end('{}')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const binding = { targetId: 'owned-fixture', contextId: 'owned-context' }
    const transport = inventoryTransport({
      ...binding,
      kind: 'owned-disposable',
      origin: `http://127.0.0.1:${address.port}`,
      protectedOrigins: ['https://protected.invalid'],
      credential: 'fake-only',
      effectsCapability: 'owned-fake-effects/4',
    })
    try {
      await (
        await transport.sendSupported(
          binding,
          'create_stock',
          '{"quantity":"7.125","location":"19"}',
        )
      ).text()
      assert.strictEqual(initialCount, 1)
      assert.deepEqual(observed, [
        { method: 'POST', path: '/api/stock/', body: '{"quantity":"7.125","location":"19"}' },
      ])
      redirect = true
      await expect(transport.sendSupported(binding, 'create_stock', '{}')).rejects.toThrow(
        /redirect_refused/,
      )
      assert.strictEqual(initialCount, 2)
      assert.strictEqual(sinkCount, 0)
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
      await new Promise<void>((resolve) => sink.close(() => resolve()))
    }
  })

  test('new Part creates and tagged reads opt into native tags on the collection and instance URLs', async () => {
    const observed: string[] = []
    const endpoint = createServer((_req, res) => {
      observed.push(`${_req.method} ${_req.url}`)
      res.writeHead(201).end('{"pk":"8101"}')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const binding = { targetId: 'owned-fixture', contextId: 'owned-context' }
    const transport = inventoryTransport({
      ...binding,
      kind: 'owned-disposable',
      origin: `http://127.0.0.1:${address.port}`,
      protectedOrigins: ['https://protected.invalid'],
      credential: 'fake-only',
      effectsCapability: 'owned-fake-effects/4',
    })
    try {
      await (
        await transport.sendSupported(
          binding,
          'create_part',
          '{"category":"81","copy_category_parameters":false,"name":"R","tags":["SMD"]}',
        )
      ).text()
      await (await transport.readSupported(binding, 'create_part', '8101')).text()
      await (await transport.read(binding, { kind: 'get_tagged_part', pk: '8101' })).text()
      await (await transport.read(binding, { kind: 'get_part', pk: '8101' })).text()
      await (await transport.sendSupported(binding, 'create_stock', '{"part":"8101"}')).text()
      assert.deepEqual(observed, [
        'POST /api/part/?tags=true',
        'GET /api/part/8101/?tags=true',
        'GET /api/part/8101/?tags=true',
        'GET /api/part/8101/',
        'POST /api/stock/',
      ])
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  })

  test('fixed binding probe uses one harmless bounded GET, refuses redirects and never accepts browser scope', async () => {
    const binding = { targetId: 'probe-target', contextId: 'probe-context' }
    const calls: {
      url: string
      method: string | undefined
      redirect: RequestRedirect | undefined
    }[] = []
    const transport = inventoryTransport(
      {
        ...binding,
        kind: 'protected-read-only',
        origin: 'https://inventory.example.invalid/',
        protectedOrigins: [],
        credential: 'synthetic-probe-key',
      },
      async (url, init) => {
        calls.push({ url: String(url), method: init?.method, redirect: init?.redirect })
        assert.strictEqual(
          new Headers(init?.headers).get('authorization'),
          'Token synthetic-probe-key',
        )
        return new Response(null, { status: 302 })
      },
    )
    await expect(transport.probe({ ...binding, contextId: 'foreign' })).rejects.toThrow(
      /target_binding_mismatch/,
    )
    assert.strictEqual(calls.length, 0)
    await expect(transport.probe(binding)).rejects.toThrow(/target_redirect_refused/)
    assert.deepEqual(calls, [
      {
        url: 'https://inventory.example.invalid/api/part/?limit=1',
        method: 'GET',
        redirect: 'manual',
      },
    ])
  })

  test('the server version is one bounded GET of the API root on the fixed binding', async () => {
    const binding = { targetId: 'version-target', contextId: 'version-context' }
    const calls: string[] = []
    const transport = inventoryTransport(
      {
        ...binding,
        kind: 'protected-read-only',
        origin: 'https://inventory.example.invalid/',
        protectedOrigins: [],
        credential: 'synthetic-version-key',
      },
      async (url, init) => {
        calls.push(`${init?.method} ${String(url)} ${init?.redirect}`)
        return new Response('{"version":"0.17.10"}', {
          headers: { 'content-type': 'application/json' },
        })
      },
    )
    await expect(transport.serverVersion({ ...binding, contextId: 'foreign' })).rejects.toThrow(
      /target_binding_mismatch/,
    )
    const response = await transport.serverVersion(binding)
    assert.strictEqual(response.status, 200)
    assert.deepEqual(calls, ['GET https://inventory.example.invalid/api/ manual'])
  })

  test('record creates need an effects capability on an owned loopback target and never reach others', async () => {
    const observed: string[] = []
    const endpoint = createServer((req, res) => {
      observed.push(`${req.method} ${req.url}`)
      res.writeHead(201).end('{"pk":"12001"}')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const binding = { targetId: 'owned-fixture', contextId: 'owned-context' }
    const owned = {
      ...binding,
      kind: 'owned-disposable' as const,
      origin: `http://127.0.0.1:${address.port}`,
      protectedOrigins: ['https://protected.invalid'],
      credential: 'fake-only',
    }
    const multipart = 'multipart/form-data; boundary=bench-0a1b'
    try {
      const unable = inventoryTransport(owned)
      await expect(unable.sendSupported(binding, 'create_location', '{}')).rejects.toThrow(
        /effects_capability_refused/,
      )
      await expect(unable.sendSupported(binding, 'create_company', '{}')).rejects.toThrow(
        /effects_capability_refused/,
      )
      await expect(
        unable.sendCompanyWithImage(binding, Buffer.from('x'), multipart),
      ).rejects.toThrow(/company_image_send_refused/)
      for (const profile of [
        { ...owned, kind: 'protected-read-only' as const },
        { ...owned, origin: 'http://inventory.example:8000' },
        { ...owned, protectedOrigins: [owned.origin] },
      ]) {
        const refused = inventoryTransport({
          ...profile,
          effectsCapability: 'owned-fake-effects/4',
        })
        await expect(refused.sendSupported(binding, 'create_location', '{}')).rejects.toThrow(
          /mutation_target_refused/,
        )
        await expect(
          refused.sendCompanyWithImage(binding, Buffer.from('x'), multipart),
        ).rejects.toThrow(/mutation_target_refused/)
      }
      assert.deepEqual(observed, [], 'no refused record create reaches any endpoint')
      const records = inventoryTransport({ ...owned, effectsCapability: 'owned-fake-effects/4' })
      await (await records.sendSupported(binding, 'create_location', '{"name":"Shelf"}')).text()
      await (await records.readSupported(binding, 'create_company', '12001')).text()
      assert.deepEqual(observed, ['POST /api/stock/location/', 'GET /api/company/12001/'])
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  })

  test('Part image and gaps fills need an effects capability, and have their own sends', async () => {
    const observed: string[] = []
    const endpoint = createServer((req, res) => {
      observed.push(`${req.method} ${req.url}`)
      res.writeHead(200).end('{"pk":"144"}')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const binding = { targetId: 'owned-fixture', contextId: 'owned-context' }
    const owned = {
      ...binding,
      kind: 'owned-disposable' as const,
      origin: `http://127.0.0.1:${address.port}`,
      protectedOrigins: ['https://protected.invalid'],
      credential: 'fake-only',
    }
    const multipart = 'multipart/form-data; boundary=bench-0a1b'
    try {
      const unable = inventoryTransport(owned)
      await expect(
        unable.sendPartImage(binding, '144', Buffer.from('x'), multipart),
      ).rejects.toThrow(/effects_capability_refused/)
      await expect(unable.sendDatasheet(binding, Buffer.from('x'), multipart)).rejects.toThrow(
        /effects_capability_refused/,
      )
      await expect(unable.sendParameterFill(binding, { mode: 'create' }, '{}')).rejects.toThrow(
        /effects_capability_refused/,
      )
      await expect(
        unable.sendParameterFill(binding, { mode: 'update', pk: '5501' }, '{}'),
      ).rejects.toThrow(/effects_capability_refused/)
      await expect(unable.readSupported(binding, 'part_image', '144')).rejects.toThrow(
        /effects_read_refused/,
      )
      await expect(unable.sendSupported(binding, 'parameter_fill', '{}')).rejects.toThrow(
        /effects_capability_refused/,
      )
      const refused = inventoryTransport({
        ...owned,
        kind: 'protected-read-only',
        effectsCapability: 'owned-fake-effects/4',
      })
      await expect(
        refused.sendPartImage(binding, '144', Buffer.from('x'), multipart),
      ).rejects.toThrow(/mutation_target_refused/)
      assert.deepEqual(observed, [], 'no refused send reaches any endpoint')
      const stage = inventoryTransport({ ...owned, effectsCapability: 'owned-fake-effects/4' })
      await expect(stage.sendPartImage(binding, '0', Buffer.from('x'), multipart)).rejects.toThrow(
        /effects_capability_refused|part_image_send_refused/,
      )
      await expect(
        stage.sendPartImage(binding, '144', Buffer.from('x'), 'application/json'),
      ).rejects.toThrow(/part_image_send_refused/)
      await expect(
        stage.sendSupported(binding, 'part_image', '{}'),
        'the new kinds have their own sends',
      ).rejects.toThrow(/effects_capability_refused/)
      assert.deepEqual(observed, [])
      await (await stage.sendSupported(binding, 'create_location', '{"name":"Shelf"}')).text()
      await (await stage.sendPartImage(binding, '144', Buffer.from('x'), multipart)).text()
      await (await stage.sendDatasheet(binding, Buffer.from('x'), multipart)).text()
      await (await stage.sendParameterFill(binding, { mode: 'create' }, '{"data":"1"}')).text()
      await (
        await stage.sendParameterFill(binding, { mode: 'update', pk: '5501' }, '{"data":"1"}')
      ).text()
      await (await stage.readSupported(binding, 'part_image', '144')).text()
      await (await stage.readSupported(binding, 'parameter_fill', '5501')).text()
      assert.deepEqual(observed, [
        'POST /api/stock/location/',
        'PATCH /api/part/144/',
        'POST /api/attachment/',
        'POST /api/parameter/',
        'PATCH /api/parameter/5501/',
        'GET /api/part/144/',
        'GET /api/parameter/5501/',
      ])
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  })

  test('response timeout stays live through a stalled streaming body on both default and refuseEcho paths', async () => {
    const openResponses = new Set<import('node:http').ServerResponse>()
    const endpoint = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (req.url?.includes('search=fast')) {
        res.end('{"count":0,"results":[]}')
        return
      }
      openResponses.add(res)
      res.on('close', () => openResponses.delete(res))
      res.write('{"count":1,"results":[')
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert(address && typeof address !== 'string')
    const binding = { targetId: 'stall-target', contextId: 'stall-context' }
    const profile: TargetProfile = {
      ...binding,
      kind: 'protected-read-only',
      origin: `http://127.0.0.1:${address.port}`,
      protectedOrigins: [`http://127.0.0.1:${address.port}`],
      credential: 'stall-token-secret',
    }
    try {
      for (const refuseEcho of [false, true]) {
        const transport = inventoryTransport(profile, undefined, { refuseEcho })
        const fast = await transport.list(
          binding,
          { kind: 'list_locations', limit: 1, offset: 0, search: 'fast' },
          500,
        )
        assert.strictEqual(await fast.text(), '{"count":0,"results":[]}')

        const stalled = await transport.list(
          binding,
          { kind: 'list_locations', limit: 1, offset: 0, search: 'stall' },
          80,
        )
        assert.strictEqual(stalled.status, 200)
        await expect(stalled.text()).rejects.toThrow()
      }
    } finally {
      for (const res of openResponses) {
        res.destroy()
      }
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  })

  test('an upstream body error between reads cancels the transport timer immediately on default and refuseEcho paths', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const binding = { targetId: 'err-target', contextId: 'err-context' }
    const profile: TargetProfile = {
      ...binding,
      kind: 'protected-read-only',
      origin: 'https://inventory.example.invalid',
      protectedOrigins: ['https://inventory.example.invalid'],
      credential: 'err-token-secret',
    }
    for (const refuseEcho of [false, true]) {
      let sourceController!: ReadableStreamDefaultController<Uint8Array>
      const source = new ReadableStream<Uint8Array>({
        start(controller) {
          sourceController = controller
          // Queue multiple chunks to exercise backpressure while paused between reads.
          for (let index = 0; index < 4; index += 1) {
            controller.enqueue(new TextEncoder().encode(`{"chunk":${index}}`))
          }
        },
      })
      const transport = inventoryTransport(
        profile,
        async () =>
          new Response(source, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        { refuseEcho },
      )
      const response = await transport.read(binding, { kind: 'get_part', pk: '1' })
      assert.strictEqual(manual.pendingTimers().length, 1)
      const reader = response.body!.getReader()
      const first = await reader.read()
      assert.strictEqual(first.done, false)
      assert.strictEqual(manual.pendingTimers().length, 1)

      // Source fails under backpressure while the consumer is paused between reads.
      sourceController.error(new Error('upstream_reset'))
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(manual.pendingTimers(), [])
      await expect(reader.read()).rejects.toThrow(/upstream_reset/)
    }
  })
})
