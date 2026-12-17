import { useSystemClock } from '#test/support/clocks.ts'
import { test, describe } from 'vitest'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import {
  inventoryTransport,
  isDesignatedOrigin,
  type TargetProfile,
} from '#/inventory/transport.ts'

useSystemClock()

describe('transport.designated', () => {
  const binding = { targetId: 'designated-target', contextId: 'designated-context' }
  const EXTERNAL = 'https://inventory.example'
  const LOCAL = 'http://127.0.0.1:4320'

  /** A controlled endpoint standing in for a protected origin; it counts every request it gets. */
  async function protectedEndpoint() {
    let requests = 0
    const server = createServer((_request, response) => {
      requests += 1
      response.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert(address && typeof address !== 'string')
    return {
      origin: `http://127.0.0.1:${address.port}`,
      requests: () => requests,
      close: () => closeServer(server),
    }
  }

  function closeServer(server: Server) {
    return new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** Records every call the transport makes instead of sending it. */
  function recordingSend() {
    const calls: string[] = []
    const send: typeof fetch = async (url, init) => {
      calls.push(`${init?.method} ${String(url)}`)
      return new Response('[{"pk":7}]', { status: 201 })
    }
    return { calls, send }
  }

  function designated(overrides: Partial<TargetProfile> = {}): TargetProfile {
    return {
      ...binding,
      kind: 'designated-inventree',
      origin: EXTERNAL,
      designatedOrigin: EXTERNAL,
      protectedOrigins: ['http://127.0.0.1:4300'],
      credential: 'synthetic-writer',
      effectsCapability: 'inventree-effects/1',
      ...overrides,
    } as TargetProfile
  }

  test('a designated profile sends exactly one write to its designated HTTPS origin', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(designated(), send)

    await (await transport.sendSupported(binding, 'create_stock', '{"part":"7"}')).text()

    assert.deepEqual(calls, ['POST https://inventory.example/api/stock/'])
  })

  test('a designated profile aimed anywhere but its designated origin is refused before transport', async () => {
    const guarded = await protectedEndpoint()
    const { calls, send } = recordingSend()
    try {
      const refusedProfiles: [string, Partial<TargetProfile>][] = [
        ['another host', { origin: 'https://other.example' }],
        ['the HTTP form of the designated host', { origin: 'http://inventory.example' }],
        ['the designated host on another port', { origin: 'https://inventory.example:8443' }],
        ['no designated origin', { designatedOrigin: undefined }],
        [
          'an HTTP designation other than the local stack',
          {
            origin: 'http://inventory.example',
            designatedOrigin: 'http://inventory.example',
          },
        ],
        [
          'a loopback port other than the local stack',
          {
            origin: 'http://127.0.0.1:4321',
            designatedOrigin: 'http://127.0.0.1:4321',
          },
        ],
        ['an empty protected set', { protectedOrigins: [] }],
        [
          'a protected set holding the designated origin',
          {
            protectedOrigins: [guarded.origin, EXTERNAL],
          },
        ],
        [
          'a protected origin as the designation',
          {
            origin: guarded.origin,
            designatedOrigin: guarded.origin,
            protectedOrigins: [guarded.origin],
          },
        ],
      ]
      for (const [name, overrides] of refusedProfiles) {
        const transport = inventoryTransport(designated(overrides), send)
        await assert.rejects(
          transport.sendSupported(binding, 'create_stock', '{"part":"7"}'),
          /mutation_target_refused/,
          name,
        )
        await assert.rejects(
          transport.readSupported(binding, 'create_stock', '7'),
          /mutation_target_refused/,
          name,
        )
      }

      assert.deepEqual(calls, [], 'no refused send reaches any transport')
      assert.equal(guarded.requests(), 0, 'the protected endpoint records no request')
    } finally {
      await guarded.close()
    }
  })

  test('the local designated server is reached only by its exact origin, beside protected loopbacks', async () => {
    const app = await protectedEndpoint()
    const fake = await protectedEndpoint()
    const { calls, send } = recordingSend()
    try {
      const local = designated({
        origin: LOCAL,
        designatedOrigin: LOCAL,
        protectedOrigins: [app.origin, fake.origin],
      })
      await (
        await inventoryTransport(local, send).sendSupported(binding, 'create_stock', '{}')
      ).text()

      const aliased = inventoryTransport({ ...local, origin: 'http://localhost:4320' }, send)
      await assert.rejects(
        aliased.sendSupported(binding, 'create_stock', '{}'),
        /mutation_target_refused/,
      )

      assert.deepEqual(calls, ['POST http://127.0.0.1:4320/api/stock/'])
      assert.equal(app.requests() + fake.requests(), 0)
    } finally {
      await app.close()
      await fake.close()
    }
  })

  test('owned-fake capabilities never authorize a designated write, nor inventree-effects an owned one', async () => {
    const { calls, send } = recordingSend()
    const multipart = 'multipart/form-data; boundary=bench-0a1b'
    for (const capability of [
      'owned-fake-effects/1',
      'owned-fake-effects/3',
      'owned-fake-effects/4',
    ] as const) {
      const transport = inventoryTransport(designated({ effectsCapability: capability }), send)
      await assert.rejects(
        transport.sendSupported(binding, 'create_stock', '{}'),
        /effects_capability_refused/,
        capability,
      )
      await assert.rejects(
        transport.sendPartImage(binding, '7', Buffer.from('x'), multipart),
        /effects_capability_refused/,
        capability,
      )
      await assert.rejects(
        transport.readSupported(binding, 'create_stock', '7'),
        /effects_read_refused/,
        capability,
      )
    }
    const owned = inventoryTransport(
      {
        ...binding,
        kind: 'owned-disposable',
        origin: 'http://127.0.0.1:4399',
        protectedOrigins: ['https://protected.invalid'],
        credential: 'fake-only',
        effectsCapability: 'inventree-effects/1',
      },
      send,
    )
    await assert.rejects(
      owned.sendSupported(binding, 'create_stock', '{}'),
      /effects_capability_refused/,
    )

    assert.deepEqual(calls, [])
  })

  test('a designated profile never sends the owned fake stock or media requests', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(
      designated({ attachmentCapability: 'owned-fake-media/1' }),
      send,
    )

    await assert.rejects(transport.sendStock(binding, '{}'), /mutation_target_refused/)
    await assert.rejects(
      transport.sendAttachment(
        binding,
        {
          artifactKey: '00000000-0000-4000-8000-000000000001',
          stockPk: '7',
          digest: '0'.repeat(64),
          byteSize: '1',
          mediaType: 'image/png',
        },
        Buffer.from('x'),
      ),
      /mutation_target_refused|attachment_capability_refused/,
    )

    assert.deepEqual(calls, [])
  })

  test('a designated profile carries every admitted kind to its own origin', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(designated(), send)
    const multipart = 'multipart/form-data; boundary=bench-0a1b'

    await (await transport.sendSupported(binding, 'create_location', '{}')).text()
    await (await transport.sendPartImage(binding, '7', Buffer.from('x'), multipart)).text()
    await (await transport.sendParameterFill(binding, { mode: 'create' }, '{}')).text()
    await (await transport.readSupported(binding, 'create_part', '7')).text()

    assert.deepEqual(calls, [
      'POST https://inventory.example/api/stock/location/',
      'PATCH https://inventory.example/api/part/7/',
      'POST https://inventory.example/api/parameter/',
      'GET https://inventory.example/api/part/7/?tags=true',
    ])
  })

  test('a designated origin is exactly what the deployment table admits', () => {
    for (const origin of [
      LOCAL,
      EXTERNAL,
      'https://inventory.example:8443',
      'https://10.0.0.5',
      'https://xn--bcher-kva.example',
    ]) {
      assert.ok(isDesignatedOrigin(origin), origin)
    }
    // Each of these is refused by the 0069 origin trigger, so designation must refuse it first.
    for (const origin of [
      'https://[::1]',
      'https://a_b.example',
      'https://-inventory.example',
      'https://inventory..example',
      'https://inventory.example.',
      'https://inventory.example:443',
      'https://Inventory.example',
      'http://127.0.0.1:4321',
    ]) {
      assert.equal(isDesignatedOrigin(origin), false, origin)
    }
  })
})
