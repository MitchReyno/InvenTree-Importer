import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'

useSystemClock()

describe('transport-fourth', () => {
  const SOURCE = '00000000-0000-4000-8000-000000000021'
  const CONTRIBUTION = '00000000-0000-4000-8000-000000000022'
  const KEY = `bi1:${SOURCE}:${CONTRIBUTION}`
  const binding = {
    targetId: 'owned-target',
    contextId: 'owned-context',
    originalSourceKey: SOURCE,
  }

  function owned(effectsCapability: TargetProfile['effectsCapability']): TargetProfile {
    return {
      targetId: binding.targetId,
      contextId: binding.contextId,
      kind: 'owned-disposable',
      origin: 'http://127.0.0.1:4399',
      protectedOrigins: ['https://protected.invalid'],
      credential: 'synthetic-writer',
      effectsCapability,
    }
  }

  /** Records every request the transport would send instead of sending it. */
  function recordingSend() {
    const calls: { method: string; path: string; body: string }[] = []
    const send: typeof fetch = async (url, init) => {
      calls.push({
        method: String(init?.method),
        path: new URL(String(url)).pathname,
        body: typeof init?.body === 'string' ? init.body : '',
      })
      return new Response('{}', { status: 200 })
    }
    return { calls, send }
  }

  test('the own-key scan posts only the run’s own bi1 key to /api/barcode/', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(owned('owned-fake-effects/4'), send)
    await transport.scanOwnKey(binding, { barcode: KEY })
    assert.deepEqual(calls, [
      { method: 'POST', path: '/api/barcode/', body: JSON.stringify({ barcode: KEY }) },
    ])
  })

  test('a barcode scan of a foreign value or with another field is refused before transport', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(owned('owned-fake-effects/4'), send)
    for (const body of [
      { barcode: 'ABC-123' },
      { barcode: `bi1:${SOURCE}` },
      { barcode: `${KEY}:extra` },
      { barcode: `bi1:${CONTRIBUTION}:${CONTRIBUTION}` },
      { barcode: '{"stockitem":5}' },
      { barcode: KEY, stockitem: 5 },
      { barcode: 5 },
      {},
    ]) {
      await expect(
        transport.scanOwnKey(binding, body as never),
        JSON.stringify(body),
      ).rejects.toThrow(/barcode_scan_refused/)
    }
    assert.deepEqual(calls, [])
  })

  test('a barcode link or stock attachment before the fourth effects version is refused', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(owned('owned-fake-effects/3'), send)
    await expect(transport.scanOwnKey(binding, { barcode: KEY })).rejects.toThrow(
      /effects_capability_refused/,
    )
    await expect(transport.sendStockLink(binding, KEY, '5')).rejects.toThrow(
      /effects_capability_refused/,
    )
    await expect(
      transport.sendStockAttachment(
        binding,
        Buffer.from('x'),
        'multipart/form-data; boundary=bench-a1',
      ),
    ).rejects.toThrow(/effects_capability_refused/)
    assert.deepEqual(calls, [])
  })

  test('a link names the run’s key and the item as a number, and nothing else', async () => {
    const { calls, send } = recordingSend()
    const transport = inventoryTransport(owned('owned-fake-effects/4'), send)
    await transport.sendStockLink(binding, KEY, '812')
    assert.deepEqual(calls, [
      {
        method: 'POST',
        path: '/api/barcode/link/',
        body: JSON.stringify({ barcode: KEY, stockitem: 812 }),
      },
    ])
    for (const pk of ['0', '-1', '9007199254740993', 'x']) {
      await expect(transport.sendStockLink(binding, KEY, pk)).rejects.toThrow(
        /barcode_link_refused/,
      )
    }
    await expect(transport.sendStockLink(binding, 'ABC', '5')).rejects.toThrow(
      /barcode_link_refused/,
    )
    assert.strictEqual(calls.length, 1)
  })

  test('verification’s transport refuses every send before any request', async () => {
    const { readOnlyTransport } = await import('#/execution/verification-entry.service.ts')
    const { calls, send } = recordingSend()
    const transport = readOnlyTransport(inventoryTransport(owned('owned-fake-effects/4'), send))
    const sends = Object.keys(transport).filter((name) => name.startsWith('send'))
    assert.ok(sends.includes('sendStockLink') && sends.includes('sendStockAttachment'))
    for (const name of sends) {
      const method = transport[name as keyof typeof transport] as () => Promise<unknown>
      await expect(method(), name).rejects.toThrow(/verification_is_read_only/)
    }
    assert.deepEqual(calls, [])
  })
})
